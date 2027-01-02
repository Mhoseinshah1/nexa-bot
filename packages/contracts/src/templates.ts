import {
  APPEARANCE_SLOTS,
  appearanceMarkersIn,
  isAppearanceSlot,
  parseCustomEmojiMarkerBody,
} from './appearance.js';
import { CURRENCY_CODES, currencyCodeSchema, money, type Money } from './money.js';
import { OPS_LOG_TEMPLATES } from './ops-log-types.js';
import { RESELLER_REQUEST_TEMPLATES } from './reseller-requests.js';
import { RESELLER_BOT_TEMPLATES } from './reseller-hosted-bot-keys.js';
import { RESELLER_PANEL_TEMPLATES } from './reseller-panel-templates.js';
import { TERMS_BODY_MAX_LENGTH, TERMS_TITLE_MAX_LENGTH } from './terms.js';

/**
 * Customer-facing text.
 *
 * A message is addressed by a stable dotted key and stored RAW — never in its
 * rendered form. Placeholders are declared per key and validated.
 *
 * Three legacy defects motivate every rule here:
 *   - the Persian caption IS the identifier, so renaming a button renames its key;
 *   - the edit screen echoes the RENDERED text — `{first_name}` resolves in the
 *     viewing admin's own context — so the raw template cannot be read back from
 *     it, and saving from that view would bake the editor's own name into the
 *     template. The rendering is observed (TBR-TXT-004); the consequence is a
 *     HAZARD that was deliberately never tested, not a recorded event;
 *   - placeholders are unvalidated and overloaded — `{time}` means both "now"
 *     and "service duration", and units are hard-coded in copy, so one
 *     card-to-card template says تومان where its twin says ریال for the same
 *     `{price}`.
 *
 * Money is therefore never interpolated as a bare number: a `MONEY` placeholder
 * is rendered by the single Money formatter, so a unit cannot be typed by hand
 * into a template.
 *
 * Phase 0 shipped the key/placeholder machinery and the Translator port. Phase 2
 * adds what an administrator needs to change a body safely: a declared format
 * per key, required and repeatable placeholders, a body-length ceiling, and the
 * validator all three surfaces share. See
 * docs/adr/0016-template-defaults-and-overrides.md.
 */

export const PLACEHOLDER_TYPES = [
  'STRING',
  'NUMBER',
  'MONEY',
  'DATETIME',
  /**
   * Owner spec §3: the calendar DATE of an instant alone, and its TIME of day alone, each in
   * the tenant's zone and calendar — `۱۴۰۵/۰۷/۱۰` and `23:22` as separate lines. A `Date`
   * value, exactly like `DATETIME`; only the rendering differs.
   */
  'DATE',
  'TIME',
  'DURATION_DAYS',
  /** A byte QUANTITY — used, or added. Zero is zero bytes. The renderer owns the unit. */
  'BYTES',
  /**
   * A traffic ALLOWANCE in bytes, where `UNLIMITED_TRAFFIC_BYTES` (zero) means no limit. The
   * renderer owns the unit and renders zero as the word for "unlimited", never as "0": the same
   * figure means "nothing" as a quantity and "no ceiling" as an allowance, and one type for both
   * printed a raw `53687091200` for one and a `0` that said the opposite of unlimited for the
   * other (pre-release hardening §3).
   */
  'TRAFFIC_LIMIT',
] as const;
export type PlaceholderType = (typeof PLACEHOLDER_TYPES)[number];

/**
 * What a placeholder token may look like.
 *
 * An ASCII identifier, and deliberately nothing wider. `اشتراک رایگان {تست}` is
 * a live legacy button caption in which the braces are DECORATION, not a token:
 * "a substitution engine that treats every `{…}` as a variable would erase this
 * caption" (C-TXT-009). Restricting the syntax means such text passes through
 * untouched, which in turn lets validation be strict about the expressions that
 * really are tokens — a mistyped `{first_nam}` is rejected instead of being
 * shipped to customers as literal text.
 *
 * A leading digit is excluded so a token is always a name.
 */
export const PLACEHOLDER_TOKEN_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The same syntax, as a scanner over a template body. Stateless: no `g` flag. */
const PLACEHOLDER_EXPRESSION_SOURCE = '\\{([A-Za-z_][A-Za-z0-9_]*)\\}';

/** Every token-shaped expression in a body, in order, including repeats. */
export function placeholderTokensIn(body: string): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(new RegExp(PLACEHOLDER_EXPRESSION_SOURCE, 'g'))) {
    found.push(match[1] as string);
  }
  return found;
}

/**
 * How a rendered body is handed to the transport.
 *
 * `UNK-TXT-002` records that the legacy renderer's HTML contract is unstated:
 * the web help text says `<b>` is supported and must be preserved, while none of
 * the twenty Telegram templates that were read contained a tag. The corpus calls
 * that a contradiction and does not resolve it.
 *
 * We do not resolve it either. We decline to have one global answer: the format
 * is declared per key, so a key that needs markup says so and a key that does
 * not is sent as plain text with no parse mode at all.
 */
export const TEMPLATE_FORMATS = ['PLAIN_TEXT', 'TELEGRAM_HTML'] as const;
export type TemplateFormat = (typeof TEMPLATE_FORMATS)[number];

/**
 * What a revision records.
 *
 * A `SET` stores the body; a `REVERT` stores none, because reverting goes back
 * to the default rather than copying it into tenant storage.
 */
export const TEMPLATE_REVISION_ACTIONS = ['SET', 'REVERT'] as const;
export type TemplateRevisionAction = (typeof TEMPLATE_REVISION_ACTIONS)[number];

export interface PlaceholderDefinition {
  readonly token: string;
  readonly type: PlaceholderType;
  readonly description: string;
  /**
   * Whether a body must contain this token.
   *
   * A required token that an override drops is a rejection. Dropping
   * `{correlationId}` from the ping reply does not fail; it silently removes the
   * only thing that made the message useful.
   */
  readonly required: boolean;
  /** Whether the token may appear more than once in one body. */
  readonly repeatable: boolean;
  /**
   * R6 item 3. The value comes from a THIRD PARTY (a Telegram display name). The one renderer
   * strips control, bidi-override and zero-width characters from it, collapses its whitespace,
   * caps its length (`UNTRUSTED_VALUE_MAX_LENGTH`) and neutralises markup and mention
   * characters, whatever the key's format. A value that is empty after that counts as absent.
   * Only a STRING placeholder may be untrusted.
   */
  readonly untrusted?: boolean;
  /**
   * R6 item 3. What an ABSENT optional value does to its line. `DROP_LINE` (the default, and
   * the behaviour of every other key) drops a line whose placeholders are all absent;
   * `COLLAPSE` keeps the line's fixed words and closes the gap the value left — spaces and
   * punctuation — so a greeting without a name is «عزیز، خوش آمدید» and never «  عزیز، ».
   */
  readonly whenEmpty?: 'DROP_LINE' | 'COLLAPSE';
  /**
   * R6 item 3. A MONEY placeholder that renders a negative amount as «X تومان بدهی» (the
   * amount without its minus sign, then the debt word) instead of «-X تومان». The wallet
   * balance of a customer in debt; the renderer owns the word.
   */
  readonly debtWhenNegative?: boolean;
}

/** R6 item 3: the longest an untrusted value may be, in characters, after sanitising. */
export const UNTRUSTED_VALUE_MAX_LENGTH = 64;

export interface TemplateDefinition {
  /** Stable machine key. Never a display string. */
  readonly key: string;
  readonly description: string;
  readonly format: TemplateFormat;
  readonly placeholders: readonly PlaceholderDefinition[];
  /** This customer's message or caption passes through Telegram appearance decoration. */
  readonly allowsDirectCustomEmoji?: true;
  /**
   * A tighter ceiling than `TEMPLATE_BODY_MAX_LENGTH`, for a key Telegram itself bounds.
   *
   * Absent for every key a message carries. Set where the body lands in a field with its
   * own limit — a Stars invoice's title (1–32) and description (1–255): an override past
   * it would be accepted here and then refused by Telegram on every invoice for the
   * tenant, which is the failure landing on a customer instead of on the administrator
   * who typed it. Counted in UTF-16 code units, as the generic ceiling is. A key with no
   * placeholders sets it to the field's own bound, so the stored body IS the sent text. A
   * key whose placeholders carry bounded operator text sets it to what is LEFT once the
   * longest values are substituted (`TERMS_TEMPLATE_MAX_LENGTH`), so no accepted override
   * can render past Telegram's message limit.
   */
  readonly maxLength?: number;
  /**
   * How numbers, money, dates, traffic and durations are written when this template renders:
   * `PERSIAN` is the operations log group's (Round 4 PR-D) — `۱۸۸٬۰۰۰ تومان`, `۱۴۰۵/۰۷/۲۷` —
   * and absent is Latin digits, which every customer-facing text keeps. A STRING value is
   * never converted: it may be an id, a username or a code that must stay copyable.
   */
  readonly digits?: 'PERSIAN';
  /**
   * R8 A2: this key was `PLAIN_TEXT` before it became `TELEGRAM_HTML`, so a tenant override
   * saved before the change is plain text that Telegram's HTML parser would choke on (a bare
   * `&` or `<` is a parse error, and the message would not be sent). An override of such a
   * key that carries no Telegram HTML tag at all is rendered AS PLAIN TEXT — its `&`, `<` and
   * `>` escaped — exactly as it read before; one that uses a tag was written for HTML and is
   * rendered as HTML. Never set on a key that was always HTML.
   */
  readonly legacyPlainOverrides?: true;
}

/**
 * The longest body an override may store.
 *
 * Telegram's own message limit is 4,096 UTF-16 code units, so a longer body
 * could only ever fail at send time — with the failure landing on a customer's
 * message rather than on the administrator who typed it.
 *
 * The legacy limits are no help and are recorded as a conflict: the web phase
 * reports a 1,000-character cap while the text phase reports a counter reading
 * `n/8192` (`UNK-TXT-003`). Neither is adopted.
 */
export const TEMPLATE_BODY_MAX_LENGTH = 4096;

/**
 * The ceiling of `bot.terms.required` and `bot.terms.updated` (Codex 4172817732).
 *
 * Both substitute the published version's `{title}` (up to `TERMS_TITLE_MAX_LENGTH`) and
 * `{body}` (up to `TERMS_BODY_MAX_LENGTH`). Under the generic 4,096 an override could
 * render to roughly 7,700 characters — past Telegram's limit for one message. So the frame
 * an operator may write is what remains after the longest title and body, without crediting
 * the two tokens themselves: an accepted override plus any publishable version renders
 * within one message, and the accept button rides on it. Every `{icon:…}` marker becomes
 * an emoji shorter than itself, so markers only ever shrink the rendered text.
 */
export const TERMS_TEMPLATE_MAX_LENGTH =
  TEMPLATE_BODY_MAX_LENGTH - TERMS_TITLE_MAX_LENGTH - TERMS_BODY_MAX_LENGTH;

/**
 * Telegram's bound on a media caption, in UTF-16 code units after entity parsing. A
 * caption template's body may not exceed it (`maxLength`); the rendered caption is cut to
 * it at send time.
 */
export const TELEGRAM_CAPTION_MAX_LENGTH = 1024;

/**
 * UX Batch 01 item 4: the closed set of facts a connection file's caption
 * (`bot.service.file_caption`) may name. Every one is optional: a fact the service does not
 * have is absent, and the renderer drops a line made only of absent facts — the defined
 * fallback. Deliberately NOT here: the panel-side client UUID, `subId`, provider user id,
 * internal row ids and the panel's operator-facing name — credentials or internals the
 * customer is never shown. `subscription_url` IS here, because every delivery mode
 * (`PANEL_DELIVERY_MODES`) already hands the same link to the same customer.
 */
export const FILE_CAPTION_PLACEHOLDERS: readonly PlaceholderDefinition[] = [
  {
    token: 'caption',
    type: 'STRING',
    description: "The panel's own caption for this file, when it gave one.",
    required: false,
    repeatable: false,
  },
  {
    token: 'username',
    type: 'STRING',
    description: 'The service username on the panel.',
    required: false,
    repeatable: true,
  },
  {
    token: 'service_name',
    type: 'STRING',
    description: 'The name of what the customer bought (the order line title).',
    required: false,
    repeatable: true,
  },
  {
    token: 'total_volume',
    type: 'TRAFFIC_LIMIT',
    description: 'The traffic allowance; unlimited reads as unlimited.',
    required: false,
    repeatable: true,
  },
  {
    token: 'used_volume',
    type: 'BYTES',
    description: 'Traffic used, when usage has been read from the panel at least once.',
    required: false,
    repeatable: true,
  },
  {
    token: 'remaining_volume',
    type: 'BYTES',
    description: 'Traffic left, for a limited allowance whose usage is known.',
    required: false,
    repeatable: true,
  },
  {
    token: 'expiry',
    type: 'DATETIME',
    description: "The expiry instant, in the tenant's zone and calendar, when there is one.",
    required: false,
    repeatable: true,
  },
  {
    token: 'location',
    type: 'STRING',
    description: 'The location the customer was shown for this service, when there is one.',
    required: false,
    repeatable: true,
  },
  {
    token: 'status',
    type: 'STRING',
    description: "The service's state, as the service card names it.",
    required: false,
    repeatable: true,
  },
  {
    token: 'subscription_url',
    type: 'STRING',
    description: 'The subscription link the customer was already delivered.',
    required: false,
    repeatable: false,
  },
];

/**
 * Track 3 §2: the closed set of variables a panel's connection-file caption may name —
 * the default template (`bot.service.connection_files_caption`) and an operator's custom
 * template stored RAW in `panel.connection_files.caption_template`, rendered only at send
 * time. Every one is OPTIONAL: a fact the service does not have is absent, and a line made
 * only of absent facts is dropped (`renderTemplateBody`). Any other `{name}` — and any
 * `{icon:…}` marker, which this caption does not decorate — is refused at save time by
 * `connectionFileCaptionTemplateIssues`, on the server and in the Web Admin alike.
 *
 * `platform` and `file_name` describe ONE file. With the caption on the last file only
 * (the default placement) they name the last file. `platform` is the file's own name
 * without its extension — the panel's word for the platform (`Android`, `iOS MacOS`,
 * `Windows`), never a guess. Deliberately NOT here, as for `FILE_CAPTION_PLACEHOLDERS`:
 * the panel-side client UUID, sub id, provider user id and internal row ids.
 */
export const CONNECTION_FILE_CAPTION_VARIABLES: readonly PlaceholderDefinition[] = [
  {
    token: 'username',
    type: 'STRING',
    description: 'The service username on the panel.',
    required: false,
    repeatable: true,
  },
  {
    token: 'service_name',
    type: 'STRING',
    description: 'The name of what the customer bought (the order line title).',
    required: false,
    repeatable: true,
  },
  {
    token: 'product',
    type: 'STRING',
    description: "The catalogue product's current name, when the service has a product.",
    required: false,
    repeatable: true,
  },
  {
    token: 'volume_total',
    type: 'TRAFFIC_LIMIT',
    description: 'The traffic allowance; unlimited reads as unlimited.',
    required: false,
    repeatable: true,
  },
  {
    token: 'volume_used',
    type: 'BYTES',
    description: 'Traffic used, when usage has been read from the panel at least once.',
    required: false,
    repeatable: true,
  },
  {
    token: 'volume_left',
    type: 'BYTES',
    description: 'Traffic left, for a limited allowance whose usage is known; never below zero.',
    required: false,
    repeatable: true,
  },
  {
    token: 'expires_at_jalali',
    type: 'STRING',
    description: "The expiry date in the Jalali calendar and the tenant's zone, when there is one.",
    required: false,
    repeatable: true,
  },
  {
    token: 'days_left',
    type: 'NUMBER',
    description: 'Whole days until expiry, rounded up and never below zero, when there is one.',
    required: false,
    repeatable: true,
  },
  {
    token: 'platform',
    type: 'STRING',
    description: "The file's platform: its own name without the extension.",
    required: false,
    repeatable: true,
  },
  {
    token: 'file_name',
    type: 'STRING',
    description: "The file's name as the panel sent it.",
    required: false,
    repeatable: true,
  },
  {
    token: 'sub_link',
    type: 'STRING',
    description: 'The subscription link the customer was already delivered.',
    required: false,
    repeatable: true,
  },
  {
    token: 'support',
    type: 'STRING',
    description: "The tenant's first support account (`support.accounts`), as @handle.",
    required: false,
    repeatable: true,
  },
];

/** The variable names alone, in their declared order — for a picker and a test. */
export const CONNECTION_FILE_CAPTION_VARIABLE_TOKENS: readonly string[] =
  CONNECTION_FILE_CAPTION_VARIABLES.map((variable) => variable.token);

/** Why a connection-file caption template was refused. */
export type ConnectionFileCaptionIssue =
  | { readonly kind: 'EMPTY' }
  | { readonly kind: 'TOO_LONG'; readonly length: number; readonly max: number }
  /** `token` as written between the braces: `usrname`, or `icon:user`. */
  | { readonly kind: 'UNKNOWN_VARIABLE'; readonly token: string };

/**
 * Validates a connection-file caption template (Track 3 §2). Pure, and the ONE check: the
 * registry's schema for `panel.connection_files.caption_template` runs it on every write
 * and every read, and the Web Admin runs it as the operator types.
 *
 * A body is refused when it is blank, longer than Telegram's caption bound, or names a
 * variable outside `CONNECTION_FILE_CAPTION_VARIABLES` — including an `{icon:…}` marker,
 * because this caption is rendered by the closed caption grammar and never decorated. Text
 * in braces that is not an ASCII identifier (`{تست}`) is decoration, exactly as in every
 * other template (`PLACEHOLDER_TOKEN_PATTERN`).
 */
export function connectionFileCaptionTemplateIssues(body: string): ConnectionFileCaptionIssue[] {
  const issues: ConnectionFileCaptionIssue[] = [];
  if (body.trim().length === 0) issues.push({ kind: 'EMPTY' });
  if (body.length > TELEGRAM_CAPTION_MAX_LENGTH) {
    issues.push({ kind: 'TOO_LONG', length: body.length, max: TELEGRAM_CAPTION_MAX_LENGTH });
  }
  const unknown = new Set<string>();
  for (const token of placeholderTokensIn(body)) {
    if (!CONNECTION_FILE_CAPTION_VARIABLE_TOKENS.includes(token)) unknown.add(token);
  }
  for (const slot of appearanceMarkersIn(body)) unknown.add(`icon:${slot}`);
  for (const token of unknown) issues.push({ kind: 'UNKNOWN_VARIABLE', token });
  return issues;
}

/**
 * The registered keys.
 *
 * Deliberately few, and they stay that way: a key is added when something in
 * this codebase actually sends it. Phase 0's docstring said "the ~650-key
 * catalog is authored alongside Phase 2", and that was wrong twice over. The
 * figure came from one of two irreconcilable readings of the legacy store
 * (`C-TXT-COUNT` in docs/open-questions.md), and the corpus warns explicitly
 * that a template's existence proves nothing about whether its feature is
 * enabled — three well-maintained legacy templates serve paths nobody walks
 * (TBR-TXT-010/011). Harvesting a catalogue would therefore import a feature
 * list we have not built.
 *
 * See docs/adr/0016-template-defaults-and-overrides.md.
 */
export const TEMPLATES = [
  {
    key: 'bot.wheel.menu',
    description: 'Lucky wheel menu.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'status',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'points',
        type: 'STRING',
        description: 'Wheel display value.',
        required: false,
        repeatable: false,
      },
      {
        token: 'preview',
        type: 'STRING',
        description: 'The odds, when they are shown on the wheel page itself.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.odds',
    description: 'Lucky wheel odds.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'rows',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'note',
        type: 'STRING',
        description: 'What a used-up plan quota means for the odds above.',
        required: false,
        repeatable: false,
      },
      {
        token: 'page',
        type: 'STRING',
        description: 'Which page of the odds this is, when there is more than one.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.ready',
    description: 'Lucky wheel ready.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.wait',
    description: 'Lucky wheel wait.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'hours',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.disabled',
    description: 'Lucky wheel disabled.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.paused',
    description: 'Lucky wheel paused: a prize cannot be given just now. No spin was used.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.unpublished',
    description: 'Lucky wheel unpublished.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.table_changed',
    description: 'Lucky wheel table changed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.points',
    description: 'Lucky wheel points.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'points',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.spin_button',
    description: 'Lucky wheel spin button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.test_button',
    description: 'Lucky wheel test button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.odds_button',
    description: 'Lucky wheel odds button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.back_button',
    description: 'Lucky wheel back button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.next_button',
    description: 'Lucky wheel next button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.previous_button',
    description: 'Lucky wheel previous button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.result',
    description: 'Lucky wheel result.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'details',
        type: 'STRING',
        description: 'Wheel display value.',
        required: false,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the spin was recorded; absent on the result of a spin just made.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.no_prize',
    description: 'Lucky wheel no prize.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.delivered',
    description: 'Lucky wheel delivered.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'target',
        type: 'STRING',
        description: 'Where the reward went, as a sentence.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.delivering',
    description: 'Lucky wheel delivering.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'progress',
        type: 'STRING',
        description: 'How far the delivery has got, as a sentence.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.choose_service',
    description: 'Lucky wheel choose service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reward',
        type: 'STRING',
        description: 'The amount that was won.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.claim',
    description: 'A reward that goes to a service was won; the customer picks which.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reward',
        type: 'STRING',
        description: 'The amount that was won.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.choose_button',
    description: 'Opens the list of the services the reward can go to.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.leave_warning',
    description: 'Said before an unclaimed reward is given up by returning to the wheel.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reward',
        type: 'STRING',
        description: 'The amount that was won.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.forfeit_button',
    description: 'Gives the unclaimed reward up and returns to the wheel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.forfeited',
    description: 'This reward was given up before it was claimed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.test_mode',
    description: 'A separate message to an administrator who starts a simulated run of the wheel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.no_service',
    description: 'Lucky wheel no service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.needs_attention',
    description: 'Lucky wheel needs attention.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.ineligible',
    description: 'Lucky wheel ineligible.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.plan_details',
    description: 'Lucky wheel plan details.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'volume',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
      {
        token: 'days',
        type: 'STRING',
        description: 'Wheel display value.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.spinning',
    description: 'What the wheel message says while it spins.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.show_result_button',
    description: 'Shows the recorded result of a spin at once.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.other_service_button',
    description: 'Goes back to the list of services for the reward.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.confirm_button',
    description: 'Gives the reward to the chosen service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.confirm_service',
    description: 'Asks the customer to confirm the service that receives the reward.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reward',
        type: 'STRING',
        description: 'The amount that was won.',
        required: true,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The chosen service and what is left on it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.target_service',
    description: 'The reward was added to the chosen service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The service that received it, when its name is known.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.target_wallet',
    description: 'The reward was credited to the wallet.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.target_points',
    description: 'The reward was added to the club points.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.target_plan',
    description: 'The plan was created and is in the services list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.progress_queued',
    description: 'The delivery waits for its turn.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.progress_working',
    description: 'The delivery is being carried out.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.progress_uncertain',
    description: 'The panel has not confirmed the outcome yet.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.closed',
    description: 'Support closed the follow-up of this reward.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.odds_quota',
    description: 'Explains what happens when the quota of a plan reward is used up.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wheel.page',
    description: 'Which page this is.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'page',
        type: 'NUMBER',
        description: 'This page.',
        required: true,
        repeatable: false,
      },
      {
        token: 'pages',
        type: 'NUMBER',
        description: 'How many there are.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.points_won',
    description: 'A reward of club points, as an amount.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'points',
        type: 'STRING',
        description: 'How many points.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wheel.left',
    description: 'What is left on a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'STRING',
        description: 'A traffic volume or a number of days.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ping.reply',
    description: 'Reply to the /ping health command.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'correlationId',
        type: 'STRING',
        description: 'Correlation id of the update.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.command.start',
    description: 'The one-line description Telegram shows beside /start in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.catalog',
    description: 'The one-line description Telegram shows beside /catalog in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.services',
    description: 'The one-line description Telegram shows beside /services in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.wallet',
    description: 'The one-line description Telegram shows beside /wallet in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.help',
    description: 'The one-line description Telegram shows beside /help in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.miniapp',
    description: 'The one-line description Telegram shows beside /miniapp in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.command.paysupport',
    description:
      'The one-line description Telegram shows beside /paysupport: help with a payment (Telegram requires it of bots that sell for Stars).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * The labels on the persistent main-menu keyboard.
   *
   * They are template keys for the reason every other customer-facing string is one —
   * `nexa-conventions` admits no literal in a surface, and the i18n missing-key check
   * covers what is declared here. What is DIFFERENT about them is stated where they are
   * used: `MAIN_MENU_ROWS` is a ROUTING table. Since R1 the keyboard is drawn from the
   * tenant's own rendering of these keys and the route table is built from that SAME
   * rendering (plus the shared defaults, for keyboards already in a chat), so a tenant
   * renaming a button renames its route with it rather than breaking it.
   */
  {
    key: 'bot.menu.catalog',
    description: 'The main-menu button that opens the catalogue. Routes exactly as /catalog.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.services',
    description:
      "The main-menu button that lists the customer's services. Routes exactly as /services.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.wallet',
    description: 'The main-menu button that shows the wallet balance. Routes exactly as /wallet.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.help',
    description:
      'The main-menu button that answers with the command list. Routes exactly as /help.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R1: the trial's and the referral program's main-menu buttons. The referral button is
   * drawn only while its feature flag is on, the trial button (F5) only while a panel
   * offers a trial, and either only while the operator has not switched it off on the
   * bot-buttons page; the tap answers from the feature's own state either way.
   */
  {
    key: 'bot.menu.trial',
    description:
      'The main-menu button that takes a free trial service: straight to the one panel ' +
      'that offers one, or to a choice when several do. Drawn only while at least one ' +
      'panel offers a trial. Routes exactly as /trial. The default label carries the ' +
      'literal braces «{تست}»: they are decoration, not a placeholder.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.referral',
    description:
      'The main-menu button that opens the referral program: the forwardable invite, then ' +
      'the customer’s own figures. Drawn only while the referrals flag is on. Routes ' +
      'exactly as /referral.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.help',
    allowsDirectCustomEmoji: true,
    description:
      'The list of what this bot can do, answered by /help. Exists because two of the ' +
      'four commands were discoverable only by guessing: `bot.start.welcome` names ' +
      '/catalog and nothing ever named /wallet or /services. Rendered from ' +
      '`BOT_COMMANDS`, which is also what `setMyCommands` registers, so the help text ' +
      'and Telegram\u2019s own command menu cannot drift apart.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.unknown_command',
    allowsDirectCustomEmoji: true,
    description:
      'Shown when the bot receives free text or a command it does not understand. Names no command (not /help): it points at the menu buttons, and the main menu follows it with no extra tap.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.callback.stale',
    description:
      'The answer to a tapped inline button whose callback data this installation does not ' +
      'recognise: a keyboard drawn by the previous bot on the same token (MirzaBot, before ' +
      'cutover), a keyboard from an older release of this one, data a client truncated or ' +
      'made up, or a management button tapped by an account that cannot use it \u2014 one ' +
      'answer for all of them, so it is not an oracle for which shapes are routes. Its ' +
      'OWN key rather than `bot.unknown_command`: a tap on an old button is not a typed ' +
      'command, and telling the customer to send /help is an instruction about something ' +
      'they did not do. It says the button is no longer active and offers the main menu; ' +
      'it never names the button, the old action, or anything read from the data. No ' +
      'placeholders, so nothing the client sent can reach the text.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'error.internal',
    description: 'Generic failure message shown to a customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'error.permission_denied',
    description: 'Shown when an actor lacks a required permission.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },

  // Operations. Addressed to the people running the installation, not to
  // customers — but they are still text with placeholders, so they are still
  // templates, and an operator may still want to word them differently.
  //
  // The operations log group's messages (`ops.notification.*`, `ops.financial.*`,
  // `ops.support.*`, `ops.log.*`) are declared in `ops-log-types.ts` (Round 4 PR-D) and
  // spread in at the end of this list.
  //
  // WP-A4 — the Nexa-managed operations log group.
  {
    key: 'ops.group.topic_name.system',
    description:
      'The name Nexa gives the forum topic it creates for system events in the operations ' +
      'log group — and for any event no other topic claims. Read when the topic is created ' +
      'or recreated.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.payments',
    description:
      'The name Nexa gives the forum topic it creates for the payments log in the operations ' +
      'log group. Read when the topic is created or recreated.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // Spec §12 — the topics beyond the first two, each named when created or recreated.
  {
    key: 'ops.group.topic_name.errors',
    description:
      'The name Nexa gives the operations log group topic for unanticipated failures: ' +
      'unhandled exceptions and errors the API answered.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.services',
    description:
      'The name Nexa gives the operations log group topic for orders and the services ' +
      'provisioned for them.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.panels',
    description:
      'The name Nexa gives the operations log group topic for panel health, probes and ' +
      'capacity.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.bot',
    description:
      'The name Nexa gives the operations log group topic for the bots themselves: sending ' +
      'to customers, menus and commands, channel checks and token replacement.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.security',
    description:
      'The name Nexa gives the operations log group topic for refusals, sign-in lock-outs, ' +
      'administrator changes and spam protection.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // Round 4 PR-D — the two topics the log types added.
  {
    key: 'ops.group.topic_name.users',
    description:
      'The name Nexa gives the operations log group topic for customers: new customers, ' +
      'blocks and unblocks, and reseller changes.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.reports',
    description:
      'The name Nexa gives the operations log group topic for the nightly reports: the ' +
      'summary, the financial report and the panels and resellers report.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.digital_orders',
    description:
      'The name Nexa gives the operations log group topic for digital commerce new and closed orders.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.digital_payments',
    description:
      'The name Nexa gives the operations log group topic for digital commerce payments, receipts to review and payment problems.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.digital_delivery',
    description:
      'The name Nexa gives the operations log group topic for digital commerce automatic and manual deliveries and their failures.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.digital_refunds',
    description:
      'The name Nexa gives the operations log group topic for digital commerce refund requests, refunds and warranty tickets.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.digital_supply',
    description:
      'The name Nexa gives the operations log group topic for digital commerce purchases from suppliers.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.topic_name.backups',
    description:
      'The name Nexa gives the operations log group topic that receives the encrypted backup ' +
      'archives, the notice for an archive too large to send, and the backup and recovery ' +
      'events.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.connected',
    description:
      'Posted in a group after a valid connection code bound it as the operations log group.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.connect_refused',
    description:
      'Posted in a group whose connection code was not accepted. One sentence for every ' +
      'reason — unknown, expired, used or for another bot — so the reply is not an oracle ' +
      'for which codes exist.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.connect_not_forum',
    description:
      'Posted in a group that sent a connection code but is not a forum supergroup. The code ' +
      'is left unused, so the same one works once topics are switched on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'ops.group.test',
    description: 'A test message an operator sent into one topic of the operations log group.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'topic',
        type: 'STRING',
        description: 'The topic’s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'requestedBy',
        type: 'STRING',
        description: 'Display name of the administrator who asked for the test.',
        required: true,
        repeatable: false,
      },
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the test was requested.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'ops.notification.test',
    description:
      'Sent by an explicit test of the operations destination. The legacy log group could not ' +
      'be tested at all, and its forum topic id was never captured anywhere (UNK-GS-002), so a ' +
      'misconfigured destination was only ever discovered during an incident.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'requestedBy',
        type: 'STRING',
        description: 'Display name of the administrator who asked for the test.',
        required: true,
        repeatable: false,
      },
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the test was requested.',
        required: true,
        repeatable: false,
      },
    ],
  },

  // Customer-facing commerce — Phase 4.
  //
  // Every one of these is PLAIN_TEXT unless it interpolates something a reader must
  // be able to copy, because `TELEGRAM_HTML` means values are HTML-escaped and a
  // plain greeting has nothing to escape. The one exception is the subscription
  // link, which is rendered in <code> so a customer can tap to copy it.
  //
  // No template here interpolates a customer's own name. The legacy system baked an
  // admin's name into `{first_name}` for roughly 13,700 customers by saving a
  // RENDERED echo, and while the research corrects the detail of that incident the
  // hazard is real: a name placeholder is a placeholder whose value comes from a
  // third party and is rendered into a message sent to someone else. Greetings here
  // are name-free by design, and that is cheaper than an escaping rule.
  //
  // R6 item 3 relaxes that for the two /start greetings ONLY, on the owner's decision, and
  // replaces "no name" with the rules that make a name safe: the value is filled at SEND time
  // from the RECEIVING customer's own row (never an administrator's, never a stored echo);
  // the rendered text is returned to the sender and persisted nowhere; the name is an
  // `untrusted` placeholder, which the ONE renderer sanitises; and an empty value closes its
  // own gap. The Web Admin edits and previews the RAW body with a labelled sample customer.
  {
    key: 'bot.start.welcome',
    allowsDirectCustomEmoji: true,
    description:
      'Greeting for a customer the installation has not seen before. R6 item 3: it may use the ' +
      'variables below, every one filled at SEND time from the RECEIVING customer’s own data ' +
      'and never stored — a rendered greeting is not persisted anywhere (see the MirzaBot ' +
      'note above).',
    format: 'PLAIN_TEXT',
    digits: 'PERSIAN',
    placeholders: [
      {
        token: 'firstName',
        type: 'STRING',
        description:
          'The receiving customer’s own first name from Telegram, sanitised by the renderer (control and bidi characters stripped, capped, markup neutralised). Empty when Telegram sent none: the greeting then closes the gap and keeps its other words.',
        required: false,
        repeatable: false,
        untrusted: true,
        whenEmpty: 'COLLAPSE',
      },
      {
        token: 'username',
        type: 'STRING',
        description:
          'The receiving customer’s @username, or absent. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'telegramId',
        type: 'STRING',
        description: 'The receiving customer’s numeric Telegram id.',
        required: false,
        repeatable: false,
      },
      {
        token: 'date',
        type: 'STRING',
        description: 'Today’s Jalali date in Tehran, e.g. «۲ آبان ۱۴۰۵», computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'time',
        type: 'STRING',
        description: 'The Tehran time of day, e.g. «۱۸:۳۰», computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'weekday',
        type: 'STRING',
        description: 'The Persian weekday name in Tehran, computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletBalance',
        type: 'MONEY',
        description:
          'The receiving customer’s wallet balance in Toman, derived from the ledger at send time; a negative balance reads «X تومان بدهی».',
        required: false,
        repeatable: false,
        debtWhenNegative: true,
      },
      {
        token: 'activeServices',
        type: 'NUMBER',
        description: 'How many of the receiving customer’s services are serving now.',
        required: false,
        repeatable: false,
      },
      {
        token: 'nearestExpiry',
        type: 'DURATION_DAYS',
        description:
          'How long until the nearest expiry among the customer’s serving services as whole days, rounded up (e.g. «۵ روز»), or absent. A line holding only it is dropped when the customer has no such service.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.start.welcome_back',
    allowsDirectCustomEmoji: true,
    description:
      'Greeting for a returning customer, and the main-menu reply. The same variables as ' +
      '`bot.start.welcome`, filled at send time from the receiving customer’s own data.',
    format: 'PLAIN_TEXT',
    digits: 'PERSIAN',
    placeholders: [
      {
        token: 'firstName',
        type: 'STRING',
        description:
          'The receiving customer’s own first name from Telegram, sanitised by the renderer (control and bidi characters stripped, capped, markup neutralised). Empty when Telegram sent none: the greeting then closes the gap and keeps its other words.',
        required: false,
        repeatable: false,
        untrusted: true,
        whenEmpty: 'COLLAPSE',
      },
      {
        token: 'username',
        type: 'STRING',
        description:
          'The receiving customer’s @username, or absent. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'telegramId',
        type: 'STRING',
        description: 'The receiving customer’s numeric Telegram id.',
        required: false,
        repeatable: false,
      },
      {
        token: 'date',
        type: 'STRING',
        description: 'Today’s Jalali date in Tehran, e.g. «۲ آبان ۱۴۰۵», computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'time',
        type: 'STRING',
        description: 'The Tehran time of day, e.g. «۱۸:۳۰», computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'weekday',
        type: 'STRING',
        description: 'The Persian weekday name in Tehran, computed at send time.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletBalance',
        type: 'MONEY',
        description:
          'The receiving customer’s wallet balance in Toman, derived from the ledger at send time; a negative balance reads «X تومان بدهی».',
        required: false,
        repeatable: false,
        debtWhenNegative: true,
      },
      {
        token: 'activeServices',
        type: 'NUMBER',
        description: 'How many of the receiving customer’s services are serving now.',
        required: false,
        repeatable: false,
      },
      {
        token: 'nearestExpiry',
        type: 'DURATION_DAYS',
        description:
          'How long until the nearest expiry among the customer’s serving services as whole days, rounded up (e.g. «۵ روز»), or absent. A line holding only it is dropped when the customer has no such service.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.channels.join_required',
    description:
      'Package B: shown INSTEAD of what the customer asked for when Telegram says they are not ' +
      'in a channel the operator made required. The join buttons and the check button follow ' +
      'it. It must not say the action was performed, queued or will be performed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.channels.still_missing',
    description:
      'Package B: the answer to the membership check button when at least one required channel ' +
      'is still not joined. The join buttons and the check button follow it again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.channels.check_button',
    description: 'Package B: the membership check button (the owner’s label, ✅ بررسی عضویت).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.channels.join_private_button',
    description:
      'Package B: the join button of a required channel that has no public @handle — a private ' +
      'channel opened by its invite link. Numbered by its position in the list of channels shown.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The channel’s position among the join buttons, from 1.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.terms.required',
    allowsDirectCustomEmoji: true,
    description:
      'Program §6: shown INSTEAD of what the customer asked for while terms enforcement is on ' +
      'and they have not accepted the current published version. Carries that version’s title ' +
      'and text; the accept button follows it. It must not say the action was performed.',
    format: 'PLAIN_TEXT',
    maxLength: TERMS_TEMPLATE_MAX_LENGTH,
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The title of the current published version, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'body',
        type: 'STRING',
        description: 'The text of the current published version, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.terms.updated',
    allowsDirectCustomEmoji: true,
    description:
      'Program §6: the answer to an accept button of a version that is no longer the current ' +
      'one — the rules changed after the customer was shown them. Nothing was accepted; the ' +
      'current version and its own accept button follow.',
    format: 'PLAIN_TEXT',
    maxLength: TERMS_TEMPLATE_MAX_LENGTH,
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The title of the current published version, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'body',
        type: 'STRING',
        description: 'The text of the current published version, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.terms.accepted',
    description:
      'Program §6: the answer to the accept button once the acceptance is recorded (or was ' +
      'already). Batch 01 item 1: the terms message itself is EDITED into this text — no new ' +
      'message is sent — with the main-menu button under it, so the customer carries on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.terms.accept_button',
    description: 'Program §6: the button that accepts the terms and rules shown above it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R10 D5 (a): the `/start` captcha for a NEW customer while `start_captcha` is on. The
   * question is a sum of two digits; the four answers are the inline buttons under it, and
   * the right one is known only to the server. No reply here may say the customer is
   * blocked: a failure costs an attempt and, at the limit, a cooldown, never a block.
   * Latin digits, like every customer text but the two greetings (the owner's R6 decision,
   * pinned in `ops-log-types.test.ts`).
   */
  {
    key: 'bot.captcha.challenge',
    description:
      'R10 D5: the question a new customer answers before the bot serves them — `first + ' +
      'second` — with the four answer buttons under it. Sent instead of whatever they asked ' +
      'for; it must not say that action was performed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'first',
        type: 'NUMBER',
        description: 'The first number of the sum, 1 to 9.',
        required: true,
        repeatable: false,
      },
      {
        token: 'second',
        type: 'NUMBER',
        description: 'The second number of the sum, 1 to 9.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.wrong',
    description:
      'R10 D5: a wrong answer. The question message is edited into this: how many answers ' +
      'are left before a cooldown, and a NEW question with its own four buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'NUMBER',
        description: 'Wrong answers still allowed before the cooldown, at least 1.',
        required: true,
        repeatable: false,
      },
      {
        token: 'first',
        type: 'NUMBER',
        description: 'The new question’s first number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'second',
        type: 'NUMBER',
        description: 'The new question’s second number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.expired',
    description:
      'R10 D5: an answer to a question whose time ran out. Not counted as a wrong answer; ' +
      'the message is edited into a NEW question with its own four buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'first',
        type: 'NUMBER',
        description: 'The new question’s first number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'second',
        type: 'NUMBER',
        description: 'The new question’s second number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.locked',
    description:
      'R10 D5: the answers ran out. The customer waits this many minutes and then sends ' +
      '/start again for a new question. It must not say the account is blocked: it is not.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'Whole minutes left in the cooldown, rounded up, at least 1.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.option_button',
    description: 'R10 D5: one answer button under the captcha question: the number itself.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'answer',
        type: 'NUMBER',
        description: 'One of the four offered answers.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * `captcha.kind` (the second and later kinds of the `/start` captcha). IMAGE_NUMBER is sent
   * as a PHOTO whose caption is the key below; the answer is TYPED, so there are no answer
   * buttons, only «🔄 تصویر جدید». EMOJI names one item in the text and offers four emoji
   * buttons; WORD_NUMBER writes a number in Persian words and offers four Latin-digit buttons.
   * As above, no reply says the customer is blocked.
   */
  {
    key: 'bot.captcha.image_challenge',
    description:
      'The caption of the captcha picture: tell the customer to type the 4-digit number they see. Sent instead of whatever they asked for; it must not say that action was performed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.captcha.image_wrong',
    description:
      'A wrong typed answer to the picture question: how many answers are left, and a NEW picture under this caption.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'NUMBER',
        description: 'Wrong answers still allowed before the cooldown, at least 1.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.image_expired',
    description:
      'A typed answer to a picture question whose time ran out. Not counted as a wrong answer; a NEW picture is sent under this caption.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.captcha.refresh_button',
    description:
      'The button under the captcha picture that swaps it for a new one. It is not an answer and spends no attempt; a question may be swapped three times.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.captcha.emoji_challenge',
    description:
      'The emoji question: it names one fruit or animal in words and the customer taps the matching emoji among four buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The Persian name of the emoji to tap, for example «سیب».',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.emoji_wrong',
    description:
      'A wrong emoji. The question message is edited into this: how many answers are left, and a NEW emoji question with its own four buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'NUMBER',
        description: 'Wrong answers still allowed before the cooldown, at least 1.',
        required: true,
        repeatable: false,
      },
      {
        token: 'name',
        type: 'STRING',
        description: 'The new question’s emoji name.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.emoji_expired',
    description:
      'An answer to an emoji question whose time ran out. Not counted; the message is edited into a NEW emoji question.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The new question’s emoji name.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.emoji_option_button',
    description: 'One answer button under the emoji question: the emoji itself.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'emoji',
        type: 'STRING',
        description: 'One of the four offered emoji.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.word_challenge',
    description:
      'The number-in-words question: a number from 10 to 99 written in Persian words, to be chosen among four digit buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'words',
        type: 'STRING',
        description: 'The number in Persian words, for example «سی و هفت».',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.word_wrong',
    description:
      'A wrong number. The question message is edited into this: how many answers are left, and a NEW number-in-words question.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'NUMBER',
        description: 'Wrong answers still allowed before the cooldown, at least 1.',
        required: true,
        repeatable: false,
      },
      {
        token: 'words',
        type: 'STRING',
        description: 'The new question’s number in Persian words.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.captcha.word_expired',
    description:
      'An answer to a number-in-words question whose time ran out. Not counted; the message is edited into a NEW question.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'words',
        type: 'STRING',
        description: 'The new question’s number in Persian words.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.blocked',
    description:
      'Shown to a customer an operator has blocked. Says that the account cannot be ' +
      'served and nothing about why, because the reason is an operator note and not ' +
      'a statement the product makes to the person it is about.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.blocked_spam',
    description:
      'Shown to a customer anti-spam blocked (WP20, brief \u00a73.5): more than twenty ' +
      'interactions in ten seconds. The owner\u2019s sentence, word for word. Chosen when the ' +
      'stored reason is `ANTI_SPAM_BLOCK_REASON`, so an administrator\u2019s block keeps its own ' +
      'reply. While the customer keeps flooding, only the interaction that crossed the limit ' +
      'is answered, so a flood cannot be amplified into one reply per message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.blocked_with_reason',
    description:
      'Shown to a blocked customer whose block carries a reason (File 01 \u00a79, the owner\u2019s ' +
      'correction to WP10): the account is blocked, why, and to contact support. A key of its ' +
      'own beside `bot.blocked` rather than a placeholder on it, so a block with no reason ' +
      'still reads as a whole sentence and every existing override of `bot.blocked` keeps ' +
      'working. The reason is read from THIS customer\u2019s own row when the reply is rendered.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reason',
        type: 'STRING',
        description:
          'The reason stored on this customer\u2019s block, as the administrator typed it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.blocked.support_button',
    description:
      'R4 A5: the URL button under every blocked reply (spam or manual) that opens the ' +
      'support account or link from the support settings. A link, never a callback: a ' +
      'blocked customer\u2019s taps are refused, and a link still opens. Not drawn when no ' +
      'support link is configured.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.account.unblocked',
    description:
      'R4 A5: told to a customer when their block is lifted \u2014 an administrator\u2019s ' +
      'unblock from the Web Admin or the Telegram panel, of a manual or an anti-spam block. ' +
      'Sent through the customer notification lane after the unblock committed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.empty',
    description:
      'Shown when a tenant has no listed, priced, fulfillable product. The honest ' +
      'answer to an unconfigured catalogue, rather than an empty list that reads as ' +
      'a failure.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.heading',
    description:
      'Introduces the product list — which, since categories, is the list INSIDE one ' +
      'category. Reused rather than replaced so an override a tenant already wrote ' +
      'keeps working. The category NAME is not a placeholder: it is an ' +
      'operator-editable row, and the button the customer tapped already carries it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.table_name_header',
    description:
      'R4 PR-F (F2): the plan-name column heading of the plan table a rich message shows ' +
      'above the plan buttons (rich_messages on). Never sent in an ordinary message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.table_traffic_header',
    description: 'R4 PR-F (F2): the traffic column heading of the rich plan table.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.table_days_header',
    description: 'R4 PR-F (F2): the duration column heading of the rich plan table.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.table_price_header',
    description: 'R4 PR-F (F2): the price column heading of the rich plan table.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.table_traffic_cell',
    description: 'R4 PR-F (F2): one plan\u2019s traffic cell in the rich plan table.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'traffic',
        type: 'TRAFFIC_LIMIT',
        description: 'The plan\u2019s traffic allowance in bytes, or 0 for unlimited.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.catalog.table_days_cell',
    description: 'R4 PR-F (F2): one plan\u2019s duration cell in the rich plan table.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days of validity, or 0 for unlimited.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.catalog.categories_heading',
    description:
      'Introduces the CATEGORY list — the first step of the two-step browse. A ' +
      'category appears here only when it has at least one product the customer ' +
      'could actually buy, so this list never offers a dead end.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.category_empty',
    description:
      'The category the customer tapped has nothing left to sell — its last product ' +
      'was withdrawn between the two taps. An ordinary outcome rather than an error, ' +
      'and deliberately NOT the same sentence as an unconfigured catalogue: the shop ' +
      'has other categories and this one says so.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.next_page_button',
    description: 'Moves to the next page. Drawn only when a next page really exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.previous_page_button',
    description: 'Moves back a page. Drawn only when the customer is past the first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.back_to_categories_button',
    description: 'Returns from a product page to the category list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.servers_heading',
    description:
      'V099 «انتخاب سرور در خرید»: introduces the SERVER list, the first step of buying while ' +
      'sales.server_selection is on and more than one server could sell. A server (a panel) is ' +
      'listed only when it carries at least one plan the customer could buy; its button is the ' +
      'panel\u2019s name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.catalog.back_to_servers_button',
    description:
      'V099: returns from a server\u2019s category list to the server list. Choosing another ' +
      'server starts its categories afresh.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.choose',
    description:
      'Asks which of the two username modes the customer wants. Sent only when the ' +
      "panel's policy allows both; with one enabled the question has no answer to " +
      'give and that mode runs directly.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.custom_button',
    description: 'The button that starts the custom-username prompt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.automatic_button',
    description: 'The button that has the installation generate the username.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.instructions',
    description:
      'States the whole custom-username rule before the customer types: length, the ' +
      'accepted characters, the letter-and-digit requirement, and that case is not ' +
      'distinguished. Carries no payload, so a rule change is a copy change and the ' +
      'shared validator stays the single decider.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.invalid',
    description:
      'Refuses a username that does not satisfy the stated rule. Deliberately does ' +
      'not name which clause failed — the rule is shown in full beforehand, and a ' +
      'per-clause answer is a probe.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.taken',
    description:
      'Refuses a username already held on the same provider namespace, and says no ' +
      'money moved. Sent before any debit, so the statement is a fact about the ' +
      'order rather than a reassurance.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.exhausted',
    description:
      'The panel\u2019s automatic generator drew five candidates and every one was ' +
      'already held. Separate from `bot.username.taken` because the customer did ' +
      'nothing wrong and typing a different name is not the remedy \u2014 there is ' +
      'nothing for them to do but try again or ask. Sent before any debit.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.unavailable',
    description:
      'The panel\u2019s automatic configuration cannot produce a name for THIS ' +
      'purchase \u2014 the commonest case being a Telegram id long enough to push ' +
      '`TELEGRAM_ID_RANDOM` past the length limit. It names no configuration and no ' +
      'panel: an operator fixes this, and a customer being shown the internals of a ' +
      'generator learns nothing they can act on. Sent before any debit.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.mode_unavailable',
    description:
      'The customer tapped the typed-name button and the panel no longer offers ' +
      'typed names — an operator changed the policy after the button was drawn. ' +
      'The mirror of `bot.username.unavailable`, which is the same refusal the other ' +
      'way round, and it points at the choice that IS available rather than naming ' +
      'the policy that changed. Sent before any window opens and before any debit.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.username.stale',
    description:
      'An unpaid order was holding a name the current rules would not accept, so the ' +
      'hold was released and the customer chooses again. Safe precisely because no ' +
      'money has moved, which the body says.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.summary',
    description:
      'The server-calculated order summary a customer confirms. Every figure in it ' +
      'comes from the price quote, never from callback data.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description: 'The product title as snapshotted onto the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The server-calculated total.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days of validity, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic allowance in bytes, or 0 for unlimited. The renderer owns the unit.',
        required: false,
        repeatable: false,
      },
      {
        /*
         * The name the service will carry, in the summary the customer AGREES to.
         *
         * Optional because a tenant may have overridden this body before the username
         * step existed, and a required token would then throw in the resolver rather
         * than degrade — an order a customer cannot place at all, over a line of copy.
         *
         * The value is the CANONICAL lowercase form and never what they typed. Showing
         * the typed spelling here would mean the summary and the panel account say two
         * different things for every customer who used a capital.
         */
        token: 'username',
        type: 'STRING',
        description: 'The canonical username reserved for this order.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.summary_discounted',
    description:
      'The order summary for a quote with a discount (WP8). The plain summary plus the ' +
      'subtotal and the amount taken off, because a total the customer cannot reconcile ' +
      'with the list price reads as a mistake. Every figure comes from the price quote.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description: 'The product title as snapshotted onto the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The server-calculated total.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days of validity, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic allowance in bytes, or 0 for unlimited. The renderer owns the unit.',
        required: false,
        repeatable: false,
      },
      {
        /* Optional and canonical, for the reasons `bot.order.summary` gives. */
        token: 'username',
        type: 'STRING',
        description: 'The canonical username reserved for this order.',
        required: false,
        repeatable: false,
      },
      {
        token: 'subtotal',
        type: 'MONEY',
        description: "The price before any discount: the quote's BASE_PRICE amount.",
        required: true,
        repeatable: false,
      },
      {
        token: 'discount',
        type: 'MONEY',
        description:
          'The total the applied discounts took off, from the quote trace. Always greater than zero on this variant.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.summary_cashback',
    description:
      'The order summary for a quote that promises cashback and has no discount (WP8). ' +
      'Says the cashback is credited after delivery and nothing about when: it is a ' +
      'promise recorded at confirmation, not money moved.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description: 'The product title as snapshotted onto the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The server-calculated total.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days of validity, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic allowance in bytes, or 0 for unlimited. The renderer owns the unit.',
        required: false,
        repeatable: false,
      },
      {
        /* Optional and canonical, for the reasons `bot.order.summary` gives. */
        token: 'username',
        type: 'STRING',
        description: 'The canonical username reserved for this order.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cashback',
        type: 'MONEY',
        description:
          'The cashback the quote promises, credited to the wallet after delivery. Always greater than zero on this variant.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.summary_discounted_cashback',
    description:
      'The order summary for a quote with both a discount and a cashback promise (WP8). ' +
      'A variant rather than optional lines, because the renderer has no conditional ' +
      'lines and a missing value renders as its token.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description: 'The product title as snapshotted onto the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The server-calculated total.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days of validity, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic allowance in bytes, or 0 for unlimited. The renderer owns the unit.',
        required: false,
        repeatable: false,
      },
      {
        /* Optional and canonical, for the reasons `bot.order.summary` gives. */
        token: 'username',
        type: 'STRING',
        description: 'The canonical username reserved for this order.',
        required: false,
        repeatable: false,
      },
      {
        token: 'subtotal',
        type: 'MONEY',
        description: "The price before any discount: the quote's BASE_PRICE amount.",
        required: true,
        repeatable: false,
      },
      {
        token: 'discount',
        type: 'MONEY',
        description:
          'The total the applied discounts took off, from the quote trace. Always greater than zero on this variant.',
        required: true,
        repeatable: false,
      },
      {
        token: 'cashback',
        type: 'MONEY',
        description:
          'The cashback the quote promises, credited to the wallet after delivery. Always greater than zero on this variant.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.awaiting_payment',
    description: 'Confirms that an order is recorded and waiting for payment.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'total',
        type: 'MONEY',
        description: 'The amount owed.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the unpaid order will expire.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.confirm_button',
    description:
      'The label on the button a customer presses to confirm the order summary. A ' +
      'button label is customer-facing text like any other, so it is a key rather ' +
      'than a literal in a surface — and a tenant that words its confirmation ' +
      'differently changes it here, not in code.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.unavailable',
    description:
      'Shown when a product cannot be ordered — withdrawn, unpriced, or not bound to ' +
      'a panel. ONE message for all three, deliberately: the operational log names ' +
      'which it was, and the customer can act on none of them. Telling them a plan ' +
      'has no panel is telling them about our configuration.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.terms_changed',
    description:
      "Shown at confirmation when a reseller's price changed between the summary and the " +
      'tap — a tier re-priced, an override changed, a suspension or a new registration ' +
      '(`docs/wp9-reseller-audit.md` R9). Modelled on `bot.discount.no_longer_valid`: ' +
      'nothing was charged, the order was not re-priced, and the customer starts again and ' +
      'sees the quote as it now stands. It names no tier and no rate, so it tells nobody ' +
      'how the seller prices its resellers.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.expired',
    description:
      'Shown when an order is acted on after its own deadline has passed. TWO ' +
      'producers, and both are the same lapse: confirming a draft whose price hold ' +
      'expired, and — since 4C — paying for a confirmed order past the deadline the ' +
      'customer was shown in `bot.order.awaiting_payment`. Distinct from ' +
      '`bot.order.cancelled`: nobody withdrew this one, the window closed, and the ' +
      'customer has to start again rather than wonder what they did.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.not_awaiting_payment',
    description:
      'Shown when a customer taps a pay button on an order that is no longer ' +
      'awaiting payment — almost always the one they just paid for, because the ' +
      'awaiting-payment message keeps its buttons in the chat after settlement. ' +
      'It replaced `bot.order.unavailable` here, which says a PRODUCT cannot be ' +
      'bought and told a customer who had just been debited that their service was ' +
      'unavailable. Says only what is true of the ORDER and claims nothing about ' +
      'which state it reached, because a cancelled order reaches this too.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.settled',
    description:
      'Confirms that payment was accepted and the order is paid. It says nothing ' +
      'about a service: a phase that has not provisioned anything may not claim it ' +
      'has, and 4C is the phase that first sends this key. What follows a payment is ' +
      "a later phase's to announce, through its own key.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.cancelled',
    description:
      'Confirms that an order was withdrawn. Its producer, since 4H, is the customer’s ' +
      'own cancellation of an order they have not paid for. Distinct from ' +
      '`bot.order.expired`, which is the window closing on its own: this one is a ' +
      'decision the customer made, and a customer who is told their order “expired” ' +
      'when they cancelled it learns that the product did not register what they did.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R11 A11 (owner request: order-expiry edit-in-place). The order's OWN payment message,
   * edited into its end state instead of a new message under it. Two keys, because the two
   * ends say different things (`bot.order.expired` vs `bot.order.cancelled` above), and both
   * keep the order summary — code, product, amount — so the edited message is still the
   * record of what was ordered once the card number, the copy buttons and the pay buttons
   * are gone. Neither says "no money was taken": the owner removed that line.
   */
  {
    key: 'bot.order.expired_screen',
    description:
      'R11 A11: what an unpaid order\u2019s payment message becomes when its window closes — ' +
      'the `ORDER_EXPIRED` notice, EDITED onto the message that offered to pay (or sent once, ' +
      'when that message cannot be edited or is not known), and the answer to a tap on a stale ' +
      'pay button of an expired order. Keeps the order summary; carries the re-order and ' +
      'main-menu buttons and nothing that pays. Says nothing about money having been taken.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'orderCode',
        type: 'STRING',
        description:
          'The order\u2019s 8-character public code (`orderCodeOf`). Absent for a row the code backfill has not reached, and the line is dropped.',
        required: false,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description:
          'What the order was for: the order line\u2019s own title, frozen at the draft.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The amount the order asked for (its frozen total).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.cancelled_screen',
    description:
      'R11 A11: what an order\u2019s payment message becomes when the customer cancels it — ' +
      'edited onto that message (or sent once, as the `ORDER_CANCELLED` lane fallback, when it ' +
      'cannot be edited). The customer\u2019s own decision, so distinct from ' +
      '`bot.order.expired_screen`. Keeps the order summary; carries the re-order and main-menu ' +
      'buttons and nothing that pays.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'orderCode',
        type: 'STRING',
        description:
          'The order\u2019s 8-character public code (`orderCodeOf`). Absent for a row the code backfill has not reached, and the line is dropped.',
        required: false,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description:
          'What the order was for: the order line\u2019s own title, frozen at the draft.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The amount the order asked for (its frozen total).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.reorder_button',
    description:
      'R11 A11: «سفارش دوباره» under an expired or cancelled order. Opens the same product\u2019s ' +
      'purchase flow at its read-only entry (its category\u2019s product list, or the catalogue); ' +
      'no order exists until the customer confirms a new one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.main_menu_button',
    description:
      'R11 A11: «منوی اصلی» under an expired or cancelled order. Its own key, not ' +
      '`bot.menu.main_button`, because the owner worded this one differently and no two ' +
      'inline buttons share a label template.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.payment_in_review',
    description:
      'R12 F3 (OQ-R11-A11-04): the answer to a pay tap on an order whose deadline passed but whose payment is still live (a receipt under review, a gateway attempt pending or UNKNOWN, a confirmed payment not yet settled) — the sweep keeps such an order. Tells the customer the payment is being checked, not to pay again, and that the result comes in the bot. `bot.order.expired` stays the answer for a draft past its price hold, which has no payment.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.payment_status_button',
    description:
      'R12 F3: «وضعیت پرداخت» under `bot.order.payment_in_review`. Opens the live payment’s own screen (a gateway attempt’s status) or repeats the review sentence; it pays nothing and creates no payment.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.input_back_button',
    description:
      'R12 F3: «بازگشت به پیش‌فاکتور» under a typed-input prompt (discount code, service username) and under the wallet shortfall. Re-draws the order’s pre-invoice and closes the open text window; it writes nothing else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.input_cancel_button',
    description:
      'R12 F3: «انصراف» under a typed-input prompt (discount code, service username, custom-service volume and days). Closes the open text window and returns to the main menu; the draft order is left as it is and lapses by its own deadline.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.refunded_to_wallet',
    description:
      'Told to a customer whose money arrived and whose order this installation ' +
      'could not deliver: the amount is back on their wallet and they may buy ' +
      'again or withdraw it. The only sentence that follows a paid order which ' +
      'produced no service, because there is no third outcome — the product has ' +
      'no “we owe you one, an operator will look at it” state, and the sentence ' +
      'that used to stand in for one told a customer nothing they could act on. ' +
      'It names the amount and the resulting balance, both read back from the ' +
      'append-only ledger at send time — see the two placeholders below.',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * BOTH OPTIONAL, AND THAT IS THE WP3 LESSON APPLIED RATHER THAN RE-LEARNED.
       *
       * A template body is stored RAW and nothing rewrites it, so an installation
       * that overrode this key before this release holds a body with neither token.
       * Declared required, `validateTemplateBody` would refuse that body as
       * `MISSING_REQUIRED_PLACEHOLDER` — the operator could read their own override
       * and never save it again, for tokens they never wrote. That is the
       * write-only-settings failure the research records, arriving by upgrade
       * instead of by screen, and PR #57 shipped exactly this defect before Codex
       * found it.
       *
       * The runtime supplies both unconditionally, so the shipped body shows them
       * and an override that omits them simply does not. Requiring the token would
       * be the catalogue dictating what a body must SAY rather than what it may use.
       */
      {
        token: 'refundAmount',
        type: 'MONEY',
        description:
          'What was actually credited, summed from the REFUND entries the ledger ' +
          'holds for this order. Never the order total: an operator may already ' +
          'have returned part of it by bank transfer, and the sentence has to name ' +
          'what reached the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletBalance',
        type: 'MONEY',
        description:
          'The balance as of that credit — summed over every entry up to and ' +
          'including it, not read live. A resend a week later must say what was ' +
          'true when the refund landed rather than what the wallet holds today, ' +
          'or two copies of one message state two different balances.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.cancel_button',
    description:
      'The label on the button a customer presses to withdraw an order they have not ' +
      'paid for. A key rather than a literal, for the reason `bot.payment.wallet_button` ' +
      'gives. It is the ORDER, not the payment: `bot.payment.cancel_button` withdraws ' +
      'one transfer and leaves the order open to be paid another way, and these two ' +
      'appear in the same conversation, so neither label may read as the other.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.cancel_confirm',
    description:
      'The question between the cancel button and the cancellation itself. ' +
      '`bot.payment.cancel_confirm` is the same shape one aggregate over and exists for ' +
      'the same reason: the message carrying the button stays in the chat for ever, so a ' +
      'destructive tap reached by scrolling is not a decision the customer has made. It ' +
      'must say what cannot be taken back — `ORDER_MACHINE` has no edge out of ' +
      'CANCELLED, so the price they were quoted is gone and a new order starts at ' +
      'whatever the plan costs today.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.cancel_confirm_button',
    description:
      'The label on the one button that actually cancels the order. ' +
      '`bot.payment.cancel_confirm_button` is its counterpart one aggregate over, and ' +
      'both must read as an ANSWER to the question above them rather than as a fresh ' +
      'offer — that is what distinguishes the second tap from the first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.transfer_under_review',
    description:
      'Shown when a customer asks to cancel an order whose transfer they have already ' +
      'said they sent. It is NOT a refusal to be argued with: it says the claim they ' +
      'made is queued for review and that money already sent cannot be unsent by ' +
      'cancelling the order it was for. Distinct from `bot.order.not_awaiting_payment`, ' +
      'which says the order can no longer be acted on — here the order is perfectly ' +
      'live and the customer’s own earlier claim is what stops them, so the sentence ' +
      'has to say so or they simply tap again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.balance',
    description: "The customer's own balance, derived from the ledger.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The derived balance.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_button',
    description:
      'The label on the button that starts a wallet top-up. Shown under the balance, and ' +
      'only when the tenant has configured at least one preset amount and an enabled ' +
      'payment account to transfer to.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Owner spec §2.2: the two next actions under the wallet-credit message. Inline buttons
   * (`inline-buttons.ts`), so their own keys: `bot.menu.*` is the REPLY keyboard, whose
   * labels are its routes, and must not be relabelled by editing a glass button.
   */
  {
    key: 'bot.wallet.open_button',
    description:
      'The inline button that opens the wallet screen (balance and account summary) as a ' +
      'new message. Shown under the wallet-credit messages.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.history_button',
    description:
      'R12 F3: «تراکنش‌ها» under the wallet balance. Opens the customer’s last ledger movements (ten per page), edited in place.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.history',
    description:
      'R12 F3: the customer’s last wallet movements, newest first, ten per page; one line per movement (date, signed amount, what it was). Read from the ledger; nothing here changes a balance.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'lines',
        type: 'STRING',
        description: 'The page’s movement lines, already formatted, one per line.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.history_empty',
    description: 'R12 F3: the wallet has no movement yet.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.history_line_credit',
    description:
      'R12 F3: one line of the wallet history for money that CAME IN (amount, what it was, when). Composed into `bot.wallet.history`’s `{lines}`.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The movement’s amount in the selling currency, positive.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'What the movement was, in the customer’s words (from the ledger reason).',
        required: true,
        repeatable: false,
      },
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the movement was recorded.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.history_line_debit',
    description:
      'R12 F3: one line of the wallet history for money that WENT OUT (amount, what it was, when). Composed into `bot.wallet.history`’s `{lines}`.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The movement’s amount in the selling currency, positive.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'What the movement was, in the customer’s words (from the ledger reason).',
        required: true,
        repeatable: false,
      },
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the movement was recorded.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.catalog.open_button',
    description:
      'The inline button that opens the catalogue (buy a service) as a new message. Shown ' +
      'under the wallet-credit messages.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_choose',
    description:
      'Shown above the preset amounts. Carries no amount of its own: the buttons are the ' +
      'amounts, and each is rendered from the configured preset rather than from this text.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R10 D4: gift cards (wallet top-up codes). The button under the balance, the prompt that
   * opens the capture window, and the three answers. The rejection is ONE sentence for an
   * unknown, used, expired or disabled code, a reached per-customer limit and a currency
   * mismatch, so the bot is no oracle for which codes exist.
   */
  {
    key: 'bot.wallet.gift_card_button',
    description:
      'The inline button under the wallet balance that starts redeeming a gift card. Drawn ' +
      'only while the gift_cards feature is on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_ask',
    description:
      'Asks the customer to send the gift card code. The next plain message is read as the ' +
      'code, for ten minutes.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_redeemed',
    description:
      'The gift card was accepted: the amount credited to the wallet and the balance after it, ' +
      'derived from the ledger.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The face value credited.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The wallet balance after the credit.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.gift_card_limit',
    description: 'Gift batch customer limit reached.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_own',
    description: 'Already redeemed by this customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_ineligible',
    description: 'Customer outside the batch audience. No individual criterion is revealed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_invalid',
    description: 'Malformed input, before looking up any code.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_rejected',
    description:
      'Fallback for a gift card refusal when a more specific hint could disclose a code.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_rate_limited',
    description:
      'Too many refused codes in the last hour: the code was not read. Says to try again later.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.gift_card_unavailable',
    description:
      'Gift cards are switched off: a button tapped from an old wallet screen, or a code typed ' +
      'after the feature was turned off.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_unavailable',
    description:
      'Shown when a top-up is asked for and nothing can fund it — no preset amount is ' +
      'configured, or no enabled payment account exists. Says the facility is unavailable ' +
      'rather than naming the missing configuration, which is an operator’s business.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.negative_balance',
    description:
      'Shown when a purchase is refused because the wallet balance is below zero (a balance ' +
      'carried over from the previous bot). Asks the customer to top up first; a top-up ' +
      'nets against the negative balance.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_refused',
    description:
      'Shown when a chosen top-up amount cannot be used — it is no longer offered, or it ' +
      'is below the configured minimum. One sentence for both, because the customer’s ' +
      'action is the same: choose another amount. The two cases stay distinct as ERROR ' +
      'CODES, which is where an operator reads them.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_credited',
    description:
      'Sent when an operator confirms a wallet top-up. Names the PRINCIPAL credited ' +
      '(Payment File 02 \u00a718), read at send time from the `TOPUP_RECEIPT` ledger entry ' +
      'of the payment the notification names \u2014 a READER, not a producer payload (ADR ' +
      '0030 \u00a71). A gift, when there is one, is its own sentence ' +
      '(`bot.wallet.topup_gift_credited`) and is never folded into this figure.',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * OPTIONAL, for the WP3 lesson `bot.order.refunded_to_wallet` states: this key has
       * shipped with no placeholder since 4C, so an installation may hold an override
       * without the token, and declaring it required would make that override unsavable.
       * The runtime supplies it unconditionally, and sends NOTHING when the ledger holds
       * no principal for the payment — never a sentence with an empty amount.
       */
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The principal credited, from the payment\u2019s TOPUP_RECEIPT entry.',
        required: false,
        repeatable: false,
      },
      /*
       * B14: the payment's own tracking code — its stable `payments.reference`, read at send
       * time from the payment the notification names (a READER, not a payload: ADR 0030 §1),
       * so a replayed notification renders the same code. OPTIONAL for the WP3 lesson above:
       * an installation may hold an override without the token.
       */
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`), read at send time.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_gift_credited',
    description:
      'Sent when a confirmed top-up earned its route\u2019s gift (Payment File 02 \u00a718): a ' +
      'second, separate credit beside the top-up itself, which `bot.wallet.topup_credited` ' +
      'announces on its own. Never sent for a route at 0%, and never for a manual receipt ' +
      'credit. Names the gift, read at send time from the payment\u2019s `CASHBACK_TOPUP` ' +
      'ledger entry \u2014 a reader, not a payload (ADR 0030 \u00a71).',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * REQUIRED, unlike the principal's: this key is new in this package and no
       * installation can hold an override of it, so there is no body to strand.
       */
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The gift credited, from the payment\u2019s CASHBACK_TOPUP entry.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.receipt_credited_to_wallet',
    description:
      'Sent when a reviewer decided a card-to-card receipt by crediting the amount they ' +
      'judged arrived to the customer\u2019s wallet (Payment File 02 \u00a712). Says the ' +
      'transfer was NOT taken as payment of an order, that the order, when there is one, is ' +
      'still unpaid and may be paid from the wallet while it is open, and names the amount ' +
      'credited \u2014 read at send time from the payment\u2019s `RECEIPT_CREDIT` ledger entry, a ' +
      'reader rather than a payload (ADR 0030 \u00a71).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount the reviewer credited, from the RECEIPT_CREDIT entry.',
        required: true,
        repeatable: false,
      },
      /*
       * B14: the payment's own tracking code — its stable `payments.reference`, read at send
       * time from the payment the notification names (a READER, not a payload: ADR 0030 §1),
       * so a replayed notification renders the same code. OPTIONAL for the WP3 lesson above:
       * an installation may hold an override without the token.
       */
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`), read at send time.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_late_credited',
    description:
      'R5A item 4: sent when an online gateway approved a payment AFTER Nexa had told the ' +
      'customer it expired, the gateway\u2019s own inquiry re-verified the approval, and the paid ' +
      'amount was credited to the wallet. Says the payment was confirmed late and the amount is ' +
      'in the wallet; the order is not paid by it. Both figures are read at send time from the ' +
      'payment\u2019s `GATEWAY_LATE_CREDIT` ledger entry and the wallet \u2014 a reader rather ' +
      'than a payload (ADR 0030 \u00a71).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount credited, from the GATEWAY_LATE_CREDIT entry.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The customer\u2019s wallet balance now, derived from the ledger.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`), read at send time.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /* ---------------------------------------------------------------------------
   * Phase 5T — the Telegram admin surface.
   *
   * Admin-facing text, in the SAME catalogue as everything else on purpose: an
   * administrator reading a receipt in Telegram is reading text this product ships,
   * and a surface may not write a literal whatever the reader's role is.
   *
   * What none of these keys does is describe authority. The panel is drawn from the
   * permissions the guard resolves and every action re-checks server-side, so no
   * sentence here is load-bearing for access control — drawing a button is not a
   * grant and not drawing one is not a denial.
   * ------------------------------------------------------------------------- */
  {
    key: 'bot.menu.admin',
    description:
      'The keyboard button that opens the management panel. Drawn ONLY for a Telegram ' +
      'account bound to an ACTIVE administrator holding at least one of the panel\u2019s own ' +
      'permissions.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.assistant',
    description:
      'Private management assistant. Server builds the complete preview before explicit confirmation.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The selected store.',
        required: true,
        repeatable: false,
      },
      {
        token: 'message',
        type: 'STRING',
        description: 'The decision, question or incident preview.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.assistant_button',
    description: 'Opens the private incident assistant.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.assistant_cancel',
    description: 'Cancels the previewed change. Nothing is stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.assistant_confirm',
    description: 'Confirms the displayed proposal.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel',
    description:
      'The management panel\u2019s own screen. Says what is inside it and nothing about the ' +
      'installation; which sections a given administrator may open are the buttons, and ' +
      'those come from that administrator\u2019s permissions.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipts_button',
    description: 'Opens the queue of manual transfers waiting for a decision.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.section_button',
    description: 'Opens the administrator section: who holds Telegram access, and how.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipts_list',
    description:
      'Above the queue. Carries no count: the rows are the answer, and a number rendered ' +
      'beside them is one more thing that can disagree with them.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipts_none',
    description:
      'The empty queue \u2014 the only state the Mirza investigation could observe, and the ' +
      'reason its runtime behaviour is UNKNOWN rather than reproduced. Says nothing is ' +
      'waiting, never that none ever was: this section shows PENDING work and no history ' +
      'is reachable from it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipt',
    description:
      'One payment awaiting a decision, as the CAPTION of the first receipt (Payment File ' +
      '02 \u00a710: one message \u2014 the image, the context, the customer\u2019s own note, and ' +
      'the decisions as its inline buttons). The facts a reviewer reconciles against a bank ' +
      'statement: the reference the customer was told to quote, the payable amount, who ' +
      'owes it, what it pays for, and what the customer wrote beside the receipt. The file ' +
      'is sent by file_id, so no token and no URL is ever rendered. Telegram bounds a ' +
      'caption at 1,024 characters; the customer\u2019s note is shortened to fit, and a caption ' +
      'still over the bound is cut by the transport rather than refused.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference the customer quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The payable amount, frozen on the payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'customer',
        type: 'STRING',
        description: 'Who owes it: the customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      /*
       * The three below are OPTIONAL for the WP3 lesson `bot.order.refunded_to_wallet`
       * states: this key shipped in Phase 5T without them, an installation may hold an
       * override that omits them, and a required token would make it unsavable. The
       * runtime supplies all three on every render, with a dash where there is nothing.
       */
      {
        token: 'username',
        type: 'STRING',
        description:
          'The customer\u2019s Telegram username with its @, or a dash when they have none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'order',
        type: 'STRING',
        description:
          'What the payment is for: the order\u2019s frozen plan title, or a dash for a wallet top-up.',
        required: false,
        repeatable: false,
      },
      {
        token: 'note',
        type: 'STRING',
        description:
          'The caption the customer attached to the receipt, shortened to fit Telegram\u2019s ' +
          'caption bound, or a dash. Customer text: rendered here and nowhere else, never logged.',
        required: false,
        repeatable: false,
      },
      /*
       * WP10 follow-up (File 01 \u00a74, `docs/wp10-followup-audit.md` \u00a76). OPTIONAL for the
       * reason the three above are: an installation may hold an override written before
       * they existed. The runtime supplies every one on every render, with a dash where
       * there is no source \u2014 nothing here is invented.
       */
      {
        token: 'operation',
        type: 'STRING',
        description:
          'What the payment is for, as a catalogue label: a new service, a renewal, extra ' +
          'traffic, extra time, or a wallet top-up.',
        required: false,
        repeatable: false,
      },
      {
        token: 'name',
        type: 'STRING',
        description:
          'The customer\u2019s Telegram display name (first and last), or a dash. Chosen by the ' +
          'person it names, so shown and never relied on.',
        required: false,
        repeatable: false,
      },
      {
        token: 'serviceUsername',
        type: 'STRING',
        description:
          'The account name on the panel: the name the order reserved for a new service, the ' +
          'existing service\u2019s for a renewal or an add-on, or a dash when none exists yet.',
        required: false,
        repeatable: false,
      },
      /*
       * STRING, pre-rendered, for the reason `balance` is: a wallet top-up and an add-on that
       * carries no such amount have NO duration or volume, and a typed 0 would state one —
       * "0 days", which the catalogue also uses for "unlimited". A dash says there is none.
       */
      {
        token: 'durationDays',
        type: 'STRING',
        description:
          'The order\u2019s frozen duration, rendered through `bot.admin.receipt_duration`, or a ' +
          'dash when the payment has none (a wallet top-up, or an add-on carrying only traffic).',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'STRING',
        description:
          'The order\u2019s frozen traffic allowance, rendered through `bot.admin.receipt_traffic`, ' +
          'or a dash when the payment has none (a wallet top-up, or an add-on carrying only time).',
        required: false,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'STRING',
        description:
          'The customer\u2019s current wallet balance, rendered through ' +
          '`bot.admin.receipt_balance`, for a reviewer who holds `users.view` (the key the ' +
          'wallet read charges); a dash for everyone else. Read when the message is rendered.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.receipt_balance',
    description:
      'The balance as it appears inside `bot.admin.receipt`. Its own key so the amount is ' +
      'formatted by the one money renderer and a tenant may reword it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The customer\u2019s wallet balance in the payment\u2019s currency.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.receipt_duration',
    description:
      'The duration as it appears inside `bot.admin.receipt`, when the order froze one. Its own ' +
      'key so a known duration is typed and a tenant may word its unit; an unknown one is a ' +
      'dash and never reaches this key.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The order\u2019s frozen duration in days.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.receipt_traffic',
    description:
      'The traffic allowance as it appears inside `bot.admin.receipt`, when the order froze ' +
      'one. Its own key so a known volume is typed and a tenant may word its unit; an unknown ' +
      'one is a dash and never reaches this key.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description:
          'The order\u2019s frozen traffic allowance in bytes, or 0 for unlimited. The renderer ' +
          'owns the unit.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.operation_new_service',
    description: 'The operation label inside `bot.admin.receipt` for a new service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_custom_service',
    description: 'The operation label inside `bot.admin.receipt` for a custom service (Package D).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_renew',
    description:
      'The operation label inside `bot.admin.receipt` for a renewal of an existing service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_add_traffic',
    description:
      'The operation label inside `bot.admin.receipt` for extra traffic on an existing service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_add_time',
    description:
      'The operation label inside `bot.admin.receipt` for extra time on an existing service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_add_traffic_time',
    description:
      'W02: the operation label inside `bot.admin.receipt` for extra traffic and time together.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_add_devices',
    description:
      'The operation label inside `bot.admin.receipt` for extra users / devices on an ' +
      'existing service (WP-A5).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_change_location',
    description:
      'The operation label inside `bot.admin.receipt` for a paid location change of an ' +
      'existing service (WP-A6).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.operation_topup',
    description: 'The operation label inside `bot.admin.receipt` for a wallet top-up.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipt_already_approved',
    description:
      'A tap on a receipt\u2019s button after the payment was APPROVED. Says which way it was ' +
      'decided; nothing moved (WP10 follow-up \u00a75).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipt_already_rejected',
    description: 'A tap on a receipt\u2019s button after the payment was REJECTED. Nothing moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipt_already_credited',
    description:
      'A tap on a receipt\u2019s button after it was CREDITED TO THE WALLET: names the amount ' +
      'the reviewer credited, so a FAILED payment is not read as a rejection. Nothing moved.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount the credit put on the wallet.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.receipt_gone',
    description:
      'The tapped payment is no longer awaiting a decision \u2014 approved, rejected, ' +
      'withdrawn or expired since the message was drawn. A stale inline button says so ' +
      'rather than doing anything, because this message stays in the chat for ever.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.approve_button',
    description: 'Confirms the transfer, through the same application path Web Admin uses.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reject_button',
    description: 'Rejects the transfer, through the same application path Web Admin uses.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.approved',
    description:
      'The decision landed: the payment is CONFIRMED, and whatever it funds was settled ' +
      'or credited by the service rather than by this surface.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.rejected',
    description:
      'The decision landed: the payment is FAILED, and the customer is told by the ' +
      'notification lane rather than from here.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R2 (v0.3.5 real-test item 3): what the ORIGINAL review message becomes once a decision
   * is taken on it. The receipt message is edited in place — its caption when it carries the
   * file, its text when it went out as text — and loses its buttons, so the reviewer, and any
   * other reviewer whose copy was recorded, sees the outcome where the question was.
   */
  {
    key: 'bot.admin.review_approved',
    description:
      'R2: the receipt review message, edited in place after the payment was approved. ' +
      'Replaces the caption or text and removes the decision buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_rejected',
    description:
      'R2: the receipt review message, edited in place after the payment was rejected ' +
      '(with its mandatory reason).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_blocked',
    description:
      'R2: the receipt review message, edited in place after the reviewer blocked the ' +
      'customer from it. The payment itself is still pending in the review queue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_credited',
    description:
      'R2: the receipt review message, edited in place after the reviewer credited an amount ' +
      "to the customer's wallet as the receipt's disposition.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * F1 (round N): the COMPLETE final record the original receipt-review message becomes once a
   * decision is taken on it — the outcome's label (one of the four keys above, rendered
   * through the tenant's overrides) followed by the facts the reviewer decided on. Every fact
   * but the label, the customer, the amount and the reference is OPTIONAL, so a fact the
   * payment does not have (a top-up has no product, a customer may have no @username) drops
   * its whole line rather than printing a dash. The wallet lines are filled only for a
   * decision that moved the wallet, read off the ledger, and only for a viewer who may see a
   * balance (`users.view`). No card number, no file id, no link and no credential.
   */
  {
    key: 'bot.admin.review_final',
    description:
      'F1: the receipt review message, edited in place into the final record of the decision: ' +
      'the outcome line, the operation, what it bought, the service username, the customer\u2019s ' +
      'Telegram id and username, the amount and the tracking code, and for a wallet movement ' +
      'the credited amount and the balance before and after it. Replaces the caption or text ' +
      'and removes the decision buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'outcome',
        type: 'STRING',
        description:
          'The decision, rendered from its own label key (approved, rejected, blocked, credited).',
        required: true,
        repeatable: false,
      },
      {
        token: 'operation',
        type: 'STRING',
        description:
          'What the payment was for: a new service, a renewal, added traffic or time, a wallet top-up.',
        required: false,
        repeatable: false,
      },
      {
        token: 'order',
        type: 'STRING',
        description: 'The product title frozen on the order, when there is one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The order\u2019s frozen traffic allowance, when it bought one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The order\u2019s frozen duration, when it bought one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service username the order created or changes, when known.',
        required: false,
        repeatable: false,
      },
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: 'The customer\u2019s Telegram @username, when they have one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'name',
        type: 'STRING',
        description: 'The customer\u2019s Telegram display name, when they have one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The payment\u2019s amount, frozen on the payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment tracking code the customer quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'creditedAmount',
        type: 'MONEY',
        description: 'What this decision credited to the wallet, read off the ledger.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletBefore',
        type: 'MONEY',
        description: 'The wallet balance immediately before this decision\u2019s ledger entries.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletAfter',
        type: 'MONEY',
        description: 'The wallet balance immediately after this decision\u2019s ledger entries.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * F1 (round N, Codex review of #113): the caption a receipt FILE's review message becomes
   * when the complete record would not fit Telegram's 1,024-character caption. The caption is
   * never cut into a record that silently loses its last lines: it states the decision and the
   * tracking code and says the full record is in the reply — which is then sent as a reply to
   * this very message, whole. Bounded on purpose: two facts and one sentence.
   */
  {
    key: 'bot.admin.review_final_short',
    description:
      'F1: the receipt review message\u2019s caption when its complete final record is longer ' +
      'than a Telegram caption can hold: the decision and the tracking code, and a pointer to ' +
      'the full record, which is sent whole as a reply to this message.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'outcome',
        type: 'STRING',
        description: 'The decision, rendered from its own label key.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment tracking code the customer quoted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * F1: the answer to a tap on a review message ALREADY finalised — the callback's own short
   * notice, and nothing else: no decision is asked for again, and no message is sent or
   * edited. Decided from the payment's recorded disposition at the time of the tap.
   */
  {
    key: 'bot.admin.review_repeat_approved',
    description:
      'F1: a tap on a finalised review message whose payment was approved. Shown as the ' +
      'button\u2019s own notice; nothing is decided again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_repeat_rejected',
    description:
      'F1: a tap on a finalised review message whose payment was rejected. Shown as the ' +
      'button\u2019s own notice; nothing is decided again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_repeat_credited',
    description:
      'F1: a tap on a finalised review message whose receipt was closed by a wallet credit. ' +
      'Shown as the button\u2019s own notice; nothing is credited again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_repeat_blocked',
    description:
      'F1: a tap on a review message finalised by blocking the customer, whose payment is ' +
      'still undecided. Shown as the button\u2019s own notice; nothing happens again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.review_repeat_gone',
    description:
      'F1: a tap on a finalised review message whose payment is no longer awaiting review ' +
      'for any other reason. Shown as the button\u2019s own notice.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_button',
    description:
      'The third decision on a receipt (Payment File 02 \u00a712): credit an amount the reviewer ' +
      'enters to the customer\u2019s wallet instead of approving or rejecting. Drawn only for an ' +
      'administrator holding BOTH `receipts.review` and `users.wallet.credit`; the service ' +
      'charges both again, so the button advertises and never authorises.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_amount_prompt',
    description:
      'Asks the reviewer for the exact amount to credit, after the credit button opened an ' +
      'amount capture for THIS administrator and THIS payment. Only their next plain message ' +
      'is read, and only while the capture is open (INCIDENT-FIN-001); a command still routes ' +
      'as a command. States the payment, what it asked for (so the unit is plain), and how ' +
      'long the capture stays open.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'What the payment asked for, in the unit the reviewer must type.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the capture stays open, in whole minutes.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.credit_amount_invalid',
    description:
      'The reviewer\u2019s message was not an amount this installation can credit: not digits ' +
      '(Latin, Persian or Arabic, thousands separators allowed), zero, a fraction the ' +
      'currency cannot hold, or out of bounds. The capture stays open and they are asked ' +
      'again \u2014 an unreadable message is answered, never silently swallowed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'total',
        type: 'MONEY',
        description: 'What the payment asked for, as a reminder of the unit.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.credit_confirm',
    description:
      'States the EXACT amount about to be credited, to whom and against which payment, ' +
      'before anything moves. The confirm button beside it names the capture, so a second tap ' +
      'is the same credit and not another.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount the reviewer entered, as it will be credited.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference.',
        required: true,
        repeatable: false,
      },
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'What the payment asked for, for comparison.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.credit_confirm_button',
    description: 'Confirms the stated credit. Carries the capture id and nothing else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_cancel_button',
    description: 'Abandons the credit. Nothing has moved, and the receipt stays in the queue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credited',
    description:
      'The credit landed: the stated amount is on the customer\u2019s wallet, the payment is ' +
      'closed as credited, and the customer is told by the notification lane. Says that the ' +
      'order, when there is one, was NOT settled by it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount credited, as recorded.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.credit_cancelled',
    description:
      'The reviewer abandoned the credit. Nothing moved; the receipt is still waiting in the queue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_expired',
    description:
      'The amount capture closed before it was used \u2014 the reviewer took longer than its ' +
      'window, or opened another one since. Nothing moved; they start again from the receipt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_no_receipt',
    description:
      'A credit was asked of a transfer that carries no receipt. Only a receipt can be ' +
      'credited to a wallet; nothing moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.credit_currency',
    description:
      'The transfer is in a currency this installation no longer sells in, so crediting it ' +
      'would leave a balance no order can be paid from. Nothing moved; the reviewer may still ' +
      'approve or reject.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * WP10 follow-up \u2014 Block User from the receipt message (File 01 \u00a79,
   * `docs/wp10-followup-audit.md` \u00a74). Block \u2192 confirmation \u2192 mandatory reason \u2192 a
   * commit that restates it. It blocks the CUSTOMER through the customers section\u2019s own
   * path and decides nothing about the payment.
   */
  {
    key: 'bot.admin.block_button',
    description:
      'The fourth button on a receipt: block the customer who sent it. Drawn only for ' +
      '`users.block`; the block path charges it again on every tap.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.block_ask',
    description:
      'The confirmation before anything is written: names the customer and says that blocking ' +
      'does NOT approve, reject or credit the receipt, which stays in the queue.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_yes_button',
    description: 'Confirms the intention to block and asks for the reason. Writes no block.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.block_cancel_button',
    description: 'Abandons the block. Nothing about the customer changes.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.block_reason_prompt',
    description:
      'Asks for the mandatory reason. Only this administrator\u2019s next plain message, for a ' +
      'few minutes, is read as it; a command is still a command.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the reason is waited for.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_reason_invalid',
    description:
      'The message is not a usable reason (empty, or longer than the bound). The capture stays ' +
      'open for the next one; nothing was written.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest reason accepted, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_confirm',
    description:
      'Restates the customer and the reason before the block is written, so a message read ' +
      'as the reason by mistake is visible before it changes anybody. The reason is operator ' +
      'text, rendered as text.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'The reason as it will be stored.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_confirm_button',
    description: 'Writes the block. Carries the capture id and nothing else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.blocked_from_receipt',
    description:
      'The customer is blocked. Says the receipt is NOT decided by it and is still awaiting ' +
      'approve, reject or credit.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_already',
    description:
      'The customer was already blocked. The stored reason is left as it was; the receipt is ' +
      'still awaiting a decision.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.block_cancelled',
    description: 'The block was abandoned. Nothing about the customer changed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.block_expired',
    description:
      'The reason capture closed before it was used \u2014 its window passed, or another prompt ' +
      'was opened since. Nothing was written; start again from the receipt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * File 01 \u00a77, the owner\u2019s correction to the WP10 follow-up: a rejection needs a MANDATORY
   * reason. The reject button opens a reason capture; the typed reason is restated; the
   * confirm rejects, once, through the one conditional PENDING\u2192FAILED edge.
   */
  {
    key: 'bot.admin.reject_reason_prompt',
    description:
      'Asks for the mandatory reason of a rejection. Only this administrator\u2019s next plain ' +
      'message, for a few minutes, is read as it; nothing is rejected yet.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the reason is waited for.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.reject_reason_invalid',
    description:
      'The message is not a usable reason (empty, or longer than the bound). The capture stays ' +
      'open for the next one; nothing was rejected.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest reason accepted, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.reject_confirm',
    description:
      'Restates the payment and the reason before the rejection is written, and says the ' +
      'customer will be told the reason.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'The reason as it will be stored and sent to the customer.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.reject_confirm_button',
    description: 'Rejects with the stated reason. Carries the capture id and nothing else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reject_cancel_button',
    description: 'Abandons the rejection. Nothing moves; the receipt stays in the queue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reject_cancelled',
    description: 'The rejection was abandoned. Nothing moved; the receipt is still in the queue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reject_expired',
    description:
      'The reason capture closed before it was used \u2014 its window passed, or another prompt ' +
      'was opened since. Nothing was rejected; start again from the receipt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_button',
    description:
      'Opens the services section of the management panel. Drawn only for an ' +
      'administrator who holds `services.view`, and the section charges that key again ' +
      'server-side \u2014 the button decides what is advertised, never what is allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_section',
    description:
      'Introduces the two queues this section shows: services stranded in ' +
      '`UNRECONCILED`, and services whose configuration could not be delivered. Those ' +
      'two because they are the states nothing resolves on its own \u2014 every other ' +
      'state either settles itself or belongs to the customer. No placeholders: a count ' +
      'here would go stale between the render and the tap.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_none',
    description:
      'Both queues are empty. Says nothing needs attention, never that nothing ever ' +
      'did: this section shows OPEN work and no history is reachable from it \u2014 the ' +
      'same rule `bot.admin.receipts_none` states.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service',
    description:
      'One service, as an administrator sees it in Telegram. Carries the identity, the ' +
      'lifecycle, the usage, the expiry, the delivery state and the latest operation ' +
      'outcome \u2014 and NO capability: no subscription URL, no subscription ref, no ' +
      'provider client id, no panel credential. All four are bearer capabilities and a ' +
      'chat message is the worst place to put one, because it stays in that chat for ' +
      'ever and is forwardable.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description:
          'Whose service it is, by the numeric Telegram identity this installation ' +
          'holds \u2014 the handle a support conversation quotes. WP3 made this true: ' +
          'the description already said "numeric identity" while the runtime passed ' +
          'the INTERNAL uuid, which names the right person to nobody and cannot be ' +
          'typed into any command. It is still not a display name, and the service ' +
          'screen carries no wallet balance, order or payment beside it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: 'The handle an operator types into the panel. Not a credential.',
        required: true,
        repeatable: false,
      },
      {
        token: 'panel',
        type: 'STRING',
        description: 'The panel the service lives on, by the name the operator gave it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'product',
        type: 'STRING',
        description: 'The plan as it was SOLD, from the order\u2019s frozen snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'state',
        type: 'STRING',
        description:
          'The lifecycle state, as the frozen vocabulary spells it \u2014 the same word the ' +
          'Web Admin, the audit row and the operational log use. An administrator ' +
          'matching a chat message against a screen needs the same token on both.',
        required: true,
        repeatable: false,
      },
      {
        token: 'delivery',
        type: 'STRING',
        description:
          'What is known about telling the customer, from the frozen vocabulary. A ' +
          'SECOND axis and never merged with the state: a provisioned account whose ' +
          'message bounced must not read as unprovisioned, because the obvious remedy ' +
          'for that is a second paid-for account on somebody\u2019s panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'usedTrafficBytes',
        type: 'BYTES',
        description: 'Traffic used, as of the last successful sync.',
        required: false,
        repeatable: false,
      },
      {
        token: 'totalTrafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The allowance in bytes, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'syncedAt',
        type: 'DATETIME',
        description:
          'When usage was last read BACK from the panel. Absent means never, and the ' +
          'copy says so rather than leaving a figure to be read as live.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the service expires. Absent means it has no expiry.',
        required: false,
        repeatable: false,
      },
      {
        token: 'operation',
        type: 'STRING',
        description:
          'The latest operation and its outcome, as the frozen vocabulary spells both, ' +
          'or that nothing has been attempted. It is what tells a planned action apart ' +
          'from a completed one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'history',
        type: 'STRING',
        description:
          'How many operations this service has, and whether that figure is exact. A ' +
          'plain number when the whole history was read; the bound with a trailing `+` ' +
          'when it was not, because the reader stops at a bound and an exact count ' +
          'would mean walking every operation the service ever had to render one ' +
          'figure; and `-` when the history could not be read AT ALL, which is a ' +
          'different fact from “none” and must never render as zero. WP3 added it so ' +
          'the screen above a SINGLE operation says whether that one is the whole ' +
          'story — the same rule the Web history now prints under its table, and the ' +
          'reason neither surface calls a long history a problem any more.',
        /*
         * NOT required, and on this key that is a decision rather than an oversight.
         *
         * `validateTemplateBody` refuses a body that omits a REQUIRED token. An
         * installation that already overrode `bot.admin.service` holds a stored body
         * predating this one — an override is raw persisted source and nothing rewrites
         * it — so requiring the token would leave that operator with a body they cannot
         * re-save: every attempt refused as MISSING_REQUIRED_PLACEHOLDER, for a token
         * they never wrote and did not ask for. That is the write-only-settings failure
         * the research records, produced by an upgrade rather than by a screen.
         *
         * The runtime supplies the value unconditionally, so the shipped body shows the
         * line and an override that omits it simply does not. Requiring the token would
         * be this catalogue dictating what a body must SAY rather than what it may use.
         */
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.service_gone',
    description:
      'The tapped service is not this tenant\u2019s, or no longer exists. ONE message for ' +
      'both, for the reason `bot.service.not_found` gives on the customer side: telling ' +
      'them apart would let anybody holding a service id learn whether it exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_sync_button',
    description: 'Reads usage back from the panel, through the canonical SYNC_USAGE operation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_resend_button',
    description:
      'Sends the customer their configuration again. Plans no operation and calls no ' +
      'provider \u2014 a resend is a message and a delivery row.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_retry_button',
    description:
      'Asks for the provider account to be created again, through `retryProvisioning` ' +
      'and its own refusals \u2014 an UNRECONCILED service is reconciled first rather than ' +
      'given a second account.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_reconcile_button',
    description:
      'Resolves an UNRECONCILED service against its panel, which is how a lost create ' +
      'is settled without asking for a duplicate account.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_suspend_button',
    description: 'Pauses the account on the panel, through the canonical SUSPEND operation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_resume_button',
    description: 'Re-enables a suspended account, through the canonical RESUME operation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_rotate_link_button',
    description:
      'ASKS to give the customer a new subscription link. Carries the asking callback, ' +
      'never the rotating one: a rotation can cut the customer off from the link they ' +
      'are using, so it is two taps, like ending a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_rotate_link_ask',
    description:
      'The confirmation screen for a new subscription link. It says what will happen — ' +
      'the panel mints a new link and the customer is sent it — and deliberately does ' +
      'NOT say the old link stops working, because that has not been proven on any ' +
      'panel (docs/rickpanel-rotate-audit.md).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_rotate_link_confirm_button',
    description: 'The second tap, and the only button that asks a panel for a new link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_terminate_button',
    description:
      'ASKS to end the service. It carries the asking callback and never the destructive ' +
      'one, which is what makes ending a service two taps in the admin panel \u2014 the ' +
      'first such flow on the admin side, and the same rule the customer half has held ' +
      'since 4E.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_terminate_ask',
    description:
      'The confirmation screen for ending a service: it says what will happen \u2014 the ' +
      'account is deleted on the panel and the customer keeps the order they paid for ' +
      '\u2014 and offers the one button that does it. The destructive callback is produced ' +
      'here and nowhere else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_terminate_confirm_button',
    description:
      'The second tap, and the only button in the admin panel whose press deletes an ' +
      'account on a provider.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_planned',
    description:
      'The request was RECORDED, and the operation is planned rather than done: no ' +
      'provider has been called yet. Saying it was done would be the legacy ' +
      '\u201c\u2705 updated\u201d for a write whose effect has not happened, and for the action ' +
      'that deletes an account that difference is the whole point.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_resent',
    description:
      'The configuration was sent to the customer. Its own key rather than ' +
      '`bot.admin.service_planned`, because a resend plans no operation and reporting a ' +
      'planned one would invent it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_unavailable',
    description:
      'The tapped action cannot be taken on this service right now \u2014 the state, the ' +
      'provider\u2019s capabilities, the panel\u2019s configuration, or an operation of that ' +
      'type already under way. ONE sentence for all of them on this surface: the ' +
      'administrator\u2019s next step is the Web Admin, where the reason is named, and the ' +
      'operational log and audit row carry the distinction. Reached by a button drawn ' +
      'before the service moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Phase 6B — the panels section.
   *
   * The rule that shapes every key below: this surface shows a panel's IDENTITY, its
   * health STATE and its occupancy, and never a credential, never an address, and never
   * a provider's response body. A chat message stays in that chat for ever and is
   * forwardable, and a panel's base URL plus a failure body is most of what somebody
   * needs to go looking. Credential creation and rotation are not here at all — they
   * are the Web Admin's, behind `panels.credentials.rotate`.
   */
  /*
   * ## The reminder settings section (Phase 6C)
   *
   * Mirza's six cron capabilities are «a flag plus a single scalar prompt» (CBR-003,
   * CBR-011), and seven of its twelve settings screens never print the value they are
   * about to replace \u2014 «an admin cannot read the current configuration without
   * overwriting it» (CBR-013, BC-SB-003). The section template below prints all eight
   * values at once, before anything is editable, which is the cure applied rather than
   * merely written down.
   *
   * There is NO typed-value prompt on this surface. Every edit is a tap on a value
   * carried in the callback data, so `INCIDENT-FIN-001` \u2014 a pending prompt
   * swallowing an unrelated message and overwriting a production setting \u2014 has no
   * mechanism to occur here at all.
   */
  {
    key: 'bot.admin.reminders_button',
    description: 'Opens the reminder settings section from the admin panel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminders_section',
    description:
      'Every reminder setting and switch, with its CURRENT value, before anything is ' +
      'editable. The three switches are shown and not toggled here: they are ' +
      'TENANT_WIDE, so ADR-0010 requires a typed confirmation and a reason, and a ' +
      'button that synthesised either would be the safeguard removed rather than met.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'expiry',
        type: 'STRING',
        description: 'Whether advance expiry reminders are on, as a state symbol.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expired',
        type: 'STRING',
        description: 'Whether the expired notice is on, as a state symbol.',
        required: false,
        repeatable: true,
      },
      {
        token: 'usage',
        type: 'STRING',
        description: 'Whether usage reminders are on, as a state symbol.',
        required: false,
        repeatable: true,
      },
      {
        token: 'firstDays',
        type: 'NUMBER',
        description: 'The tenant\u2019s first expiry threshold, in days.',
        required: false,
        repeatable: true,
      },
      {
        token: 'secondDays',
        type: 'NUMBER',
        description: 'Its second.',
        required: false,
        repeatable: true,
      },
      {
        token: 'firstPercent',
        type: 'NUMBER',
        description: 'The first usage threshold, in percent.',
        required: false,
        repeatable: true,
      },
      {
        token: 'secondPercent',
        type: 'NUMBER',
        description: 'Its second.',
        required: false,
        repeatable: true,
      },
      {
        token: 'finalPercent',
        type: 'NUMBER',
        description: 'Its last.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.admin.reminder_expiry_first_button',
    description: 'Opens the chooser for reminders.expiry_first_days.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminder_expiry_second_button',
    description: 'Opens the chooser for reminders.expiry_second_days.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminder_usage_first_button',
    description: 'Opens the chooser for reminders.usage_first_percent.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminder_usage_second_button',
    description: 'Opens the chooser for reminders.usage_second_percent.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminder_usage_final_button',
    description: 'Opens the chooser for reminders.usage_final_percent.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.reminder_choose',
    description:
      'One setting, its current value, and the values that may replace it. `setting` ' +
      'is the registry KEY rather than a translated name \u2014 the same machine key ' +
      'the Web Admin row is titled with, so an operator reading both surfaces is ' +
      'looking at one identifier and not two names for it.',
    // TELEGRAM_HTML so the registry key renders in <code>: it is a machine
    // identifier an operator may want to copy into the Web Admin, and a proportional
    // font turns `reminders.usage_first_percent` into something to squint at.
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'setting',
        type: 'STRING',
        description: 'The registry key being edited.',
        required: false,
        repeatable: true,
      },
      {
        token: 'current',
        type: 'NUMBER',
        description: 'Its value right now.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.admin.reminder_saved',
    description: 'A reminder threshold was written. Names the value that is now stored.',
    // TELEGRAM_HTML so the registry key renders in <code>: it is a machine
    // identifier an operator may want to copy into the Web Admin, and a proportional
    // font turns `reminders.usage_first_percent` into something to squint at.
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'setting',
        type: 'STRING',
        description: 'The registry key that was written.',
        required: false,
        repeatable: true,
      },
      {
        token: 'value',
        type: 'NUMBER',
        description: 'The value now stored.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.admin.reminder_refused',
    description:
      'A combination the thresholds may not take. Carries the guard\u2019s own reason, ' +
      'which names WHICH of the five is wrong and why \u2014 Mirza answers the same ' +
      'situation with `\u2b55\ufe0f \u0648\u0631\u0648\u062f\u06cc \u0646\u0627 ' +
      '\u0645\u0639\u062a\u0628\u0631` (BC-SB-004), which tells an operator nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reason',
        type: 'STRING',
        description: 'The refusal, already in Persian, from `refuseReminderThresholds`.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.admin.panels_button',
    description:
      'Opens the panels section of the management panel. Drawn only for an ' +
      'administrator who holds `panels.view`, and the section charges that key again ' +
      'server-side — the button decides what is advertised, never what is allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panels_section',
    description:
      'Introduces the fleet: one button per live panel, newest first, and a further ' +
      'page when the server says there is one. No counts here — a figure in this ' +
      'message would go stale between the render and the tap, and the occupancy an ' +
      'administrator is deciding on belongs to ONE panel rather than to the fleet, ' +
      'because a cap is per panel and a sum over mixed caps means nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panels_none',
    description:
      'This installation has no live panel. Names where one is created — the Web ' +
      'Admin — rather than offering to create one here: a panel needs credentials, ' +
      'and credentials are not entered in a chat.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panels_more_button',
    description:
      'The next page of panels, carrying the keyset cursor the server minted. Drawn ' +
      'only when the page says there is more AND the cursor fits Telegram’s 64-byte ' +
      'callback limit; a cursor that cannot be carried is a list that ends, which is ' +
      'the safe direction.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_detail',
    description:
      'One panel, as an administrator sees it in Telegram. Carries the name, the ' +
      'provider, the status, the health STATE with when it was last checked, the ' +
      'failure KIND from the frozen vocabulary when there is one, and the occupancy — ' +
      'services, held slots, the cap and the username policy. It carries NO base URL, ' +
      'NO credential, no ' +
      'masked stand-in for one, and no provider response body: all four are either a ' +
      'secret or most of the way to finding one, and this message is forwardable for ' +
      'ever.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The panel, by the name the operator gave it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'provider',
        type: 'STRING',
        description:
          'The provider, by the descriptor’s display name — a provider type is code ' +
          'in this codebase, so this is a fixed string and never a stored one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description:
          'ACTIVE, DISABLED or ARCHIVED, as the frozen vocabulary spells it — the same ' +
          'word the Web Admin, the audit row and the operational log use.',
        required: true,
        repeatable: false,
      },
      {
        token: 'health',
        type: 'STRING',
        description:
          'The latest health state, including the two this repository PROJECTS rather ' +
          'than stores: `DISABLED` for a panel nobody is probing and `UNCHECKED` for one ' +
          'nobody has probed yet. Health is latest-state-only, so there is no trend to ' +
          'draw and none is implied.',
        required: true,
        repeatable: false,
      },
      {
        token: 'checkedAt',
        type: 'DATETIME',
        description:
          'When that health was written. Absent means never, and the copy says so rather ' +
          'than leaving a state to be read as current.',
        required: false,
        repeatable: false,
      },
      {
        token: 'failure',
        type: 'STRING',
        description:
          'The failure KIND from the provider taxonomy, when the last probe failed. A ' +
          'kind and never a body: a provider’s own error text can carry a hostname, a ' +
          'path or a token fragment, and the Web Admin is where a probe is read in full.',
        required: false,
        repeatable: false,
      },
      {
        token: 'services',
        type: 'NUMBER',
        description: 'How many services occupy a slot on this panel right now.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reservations',
        type: 'NUMBER',
        description:
          'How many unexpired slots are HELD by orders that are confirmed and not yet ' +
          'settled. Its own figure rather than folded into the services count, because ' +
          'between a confirmation and a payment there is no service — and a number that ' +
          'hid them is the one that oversells the last slot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'cap',
        type: 'STRING',
        description:
          'The operator’s cap, or that there is none. A STRING rather than a number ' +
          'because “no cap” is one of its values and rendering that as 0 would read as ' +
          'a full panel — the exact inversion the null means.',
        required: true,
        repeatable: false,
      },
      {
        /*
         * Which username modes this panel offers, as two marks and a template.
         *
         * THREE placeholders rather than one composed sentence, and that is the rule
         * `UNCAPPED` already follows: a surface may pass a VALUE into a message the
         * catalogue owns, and may not build one message out of another. The words stay
         * here; the surface passes a mark or the template text.
         *
         * Optional, because a body a tenant overrode before this line existed must
         * keep rendering rather than throwing in the resolver — an administrator
         * unable to read a panel at all, over a line of copy.
         */
        token: 'usernameCustom',
        type: 'STRING',
        description: 'A mark when the panel lets a customer type their own name.',
        required: false,
        repeatable: false,
      },
      {
        token: 'usernameAutomatic',
        type: 'STRING',
        description: 'A mark when the panel lets the installation generate one.',
        required: false,
        repeatable: false,
      },
      {
        /*
         * The template itself, which is configuration and not a secret — an
         * administrator reading it is the only way to answer "why is this customer
         * called that". The base URL and the credentials stay out of this message for
         * the reasons the docblock above gives; a token list is neither.
         */
        token: 'usernameTemplate',
        type: 'STRING',
        description: 'The CUSTOM_TEMPLATE template, or a mark when the strategy does not use one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'usernamePrefix',
        type: 'STRING',
        description: 'The PREFIX_RANDOM prefix, or a mark when the strategy does not use one.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.panel_gone',
    description:
      'The tapped panel is not this tenant’s, or no longer exists. ONE message for ' +
      'both, for the reason `bot.admin.service_gone` gives: telling them apart would let ' +
      'anybody holding a panel id learn whether it exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_username_usage',
    description:
      'A `/panel_prefix` or `/panel_template` command was sent without its panel number ' +
      'or without the value to write. Reprints the syntax of both commands rather than ' +
      'opening a prompt for what was missing, the way `bot.admin.category_usage` does. ' +
      'It replaced `bot.admin.panel_gone` here, which says the panel does not exist and ' +
      'told an administrator who had named a real panel that it was missing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_test_button',
    description:
      'Runs a connection test against the panel, through the one probe implementation ' +
      'the background monitor also uses. Drawn only for `panels.edit`, which is the key ' +
      '`testConnection` charges.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_tested',
    description:
      'A real probe ran and the stored health is its result. Its own key, distinct from ' +
      'the replay below, because “tested” for a probe that did not happen is the ' +
      'legacy “✅ updated” for a write that did nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_test_replayed',
    description:
      'No probe ran: either this exact request was already served, or the panel was ' +
      'probed recently enough that repeating it would be a way to hammer somebody’s ' +
      'provider. What is shown is the STORED health, and the message says so.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_enable_button',
    description:
      'Puts a disabled panel back in service. The server refuses it unless a connection ' +
      'test has succeeded against the panel as it is NOW — see ' +
      '`bot.admin.panel_not_validated`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_disable_button',
    description:
      'Takes a panel out of service: no new sales, and the background monitor stops ' +
      'probing it. Nothing already on it is touched.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_enabled',
    description: 'The panel is ACTIVE again: sellable, and back on the monitor’s schedule.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_disabled',
    description:
      'The panel is DISABLED. Says what that does and does not mean — no new sales, ' +
      'and every service already on it keeps running — because the opposite reading ' +
      'invites an administrator to go looking for services that were never stopped.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_not_validated',
    description:
      'Enabling was refused because no successful connection test vouches for this ' +
      'panel as it is NOW. Names the remedy, which is the Test button on the same ' +
      'screen. Reached by a button drawn before a credential was replaced, and by a ' +
      'panel nobody has ever tested.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_archive_button',
    description:
      'ASKS to archive. Its callback opens the confirmation and changes nothing, which ' +
      'is the ask-then-act pair `bot.admin.service_terminate_ask` established: the ' +
      'destructive callback is produced in exactly one place.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_archive_ask',
    description:
      'The confirmation screen for archiving a panel. Says what archiving does — out ' +
      'of the catalogue, off the monitor’s schedule, out of every list, and its name ' +
      'released — and what it does NOT do, which is end anything already on it. The ' +
      'count of services still there is part of the question rather than a detail, ' +
      'because it is the number an administrator is deciding against.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'services',
        type: 'NUMBER',
        description:
          'How many services are still on this panel. None of them is ended by ' +
          'archiving, and the copy says so beside the figure.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.panel_archive_confirm_button',
    description: 'The second tap, and the only button in this section that archives a panel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_archived',
    description:
      'The panel is ARCHIVED, and its name is free for another. Says that restoring it ' +
      'is the Web Admin’s, because a restore may need a new name and a name is not ' +
      'typed into a chat on this surface.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.panel_unavailable',
    description:
      'The tapped action cannot be taken on this panel right now — the status moved, ' +
      'the credentials do not satisfy the provider’s shape, the probe budget is spent, ' +
      'or the write lost a race. ONE sentence for all of them on this surface, for the ' +
      'reason `bot.admin.service_unavailable` gives: the administrator’s next step is ' +
      'the Web Admin, where the reason is named, and the audit row and the operational ' +
      'log carry the distinction. Reached by a button drawn before the panel moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_button',
    description: 'Opens the panel\u2019s username-policy section from its detail view.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_section',
    description:
      'The panel\u2019s whole username policy, READ BACK before anything is edited: ' +
      'which of the two customer choices are on, which automatic preset is saved, its ' +
      'prefix or template, and a preview rendered from synthetic values. Every value ' +
      'is shown because a setting an operator can write and cannot read is the ' +
      'write-only settings screen this product exists to replace. It also states the ' +
      'two commands that set a prefix and a template, because those carry their ' +
      'argument rather than capturing the next message.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'panel',
        type: 'STRING',
        description: 'The panel\u2019s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'custom',
        type: 'STRING',
        description: 'A mark for the custom choice.',
        required: true,
        repeatable: false,
      },
      {
        token: 'automatic',
        type: 'STRING',
        description: 'A mark for the automatic choice.',
        required: true,
        repeatable: false,
      },
      /*
       * The four presets are marks, not a rendered name, and that is a constraint of
       * this surface rather than a preference: the runtime builds a reply as a key
       * and a bag of values, and has no translator to turn a preset's key into the
       * word for it. Passing the enum name would put `PREFIX_RANDOM` in front of a
       * Persian-speaking operator. The names therefore live in this body and the
       * runtime passes only which one is selected — the same arrangement the two
       * mode marks above already use.
       */
      {
        token: 'random',
        type: 'STRING',
        description: 'A mark when RANDOM is selected.',
        required: true,
        repeatable: false,
      },
      {
        token: 'prefixRandom',
        type: 'STRING',
        description: 'A mark when PREFIX_RANDOM is selected.',
        required: true,
        repeatable: false,
      },
      {
        token: 'telegramIdRandom',
        type: 'STRING',
        description: 'A mark when TELEGRAM_ID_RANDOM is selected.',
        required: true,
        repeatable: false,
      },
      {
        token: 'customTemplate',
        type: 'STRING',
        description: 'A mark when CUSTOM_TEMPLATE is selected.',
        required: true,
        repeatable: false,
      },
      {
        token: 'prefix',
        type: 'STRING',
        description: 'The saved prefix, or a mark for none.',
        required: true,
        repeatable: false,
      },
      {
        token: 'template',
        type: 'STRING',
        description: 'The saved template, or a mark for none.',
        required: true,
        repeatable: false,
      },
      {
        token: 'preview',
        type: 'STRING',
        description:
          'One name this policy would produce, rendered from SYNTHETIC values. It ' +
          'consumes no randomness that reaches a customer and reserves nothing.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.username_custom_button',
    description: 'Turns the customer\u2019s own-name choice on or off for this panel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_automatic_button',
    description: 'Turns the generated-name choice on or off for this panel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_strategy_random',
    description:
      'Selects the preset that draws twelve random characters. There is no button for ' +
      'CUSTOM_TEMPLATE beside these three, and the asymmetry is deliberate: the other ' +
      'three either need no configuration or have a default, and a template does not ' +
      'exist until somebody writes one \u2014 so `/panel_template` is how that preset ' +
      'is selected, in the same message that supplies the template.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_strategy_prefix_random',
    description: 'Selects and names the preset that puts a saved prefix before random characters.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_strategy_telegram_id_random',
    description: 'Selects and names the preset that uses the customer\u2019s Telegram id.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.username_refused',
    description:
      'The username policy was refused and NOTHING was written \u2014 both choices off, ' +
      'a prefix or template that cannot render a legal name, or a preset with no ' +
      'configuration behind it. The reason is passed in, because an operator fixing one ' +
      'problem per round trip is an operator who gives up.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reason',
        type: 'STRING',
        description: 'Why it was refused, in words, from the shared validator.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * The customers section, WP2.
   *
   * Eleven keys, and what they do NOT carry is the point. A customer row is a person,
   * so nothing here renders a wallet balance, an order, a service or a subscription:
   * those are four other permissions and four other surfaces, and a message an
   * administrator can forward is the worst place to put any of them in bulk. What the
   * section answers is the one question a support conversation asks — "who is this
   * Telegram account to us, and should the bot still talk to them".
   */
  /*
   * WP3 — browsing services, and reaching the customer from one.
   *
   * Six keys. The services section was a QUEUE and nothing else: the ten things needing
   * attention, with its `nextCursor` dropped deliberately because the eleventh
   * unreconciled service is not a thing an operator scrolls to. That stays. What these
   * add is the other half — a browsable, paged inventory, so a service that is
   * perfectly healthy is reachable from a phone at all — and one button, so the person
   * a service belongs to is one tap away instead of a UUID an operator cannot read.
   */
  {
    key: 'bot.admin.services_browse_button',
    description:
      'Opens the browsable list from the services section. Beside the queue, never ' +
      'instead of it: a queue answers "what needs me" and an inventory answers "where ' +
      'is this one", and collapsing them loses the first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_browse',
    description:
      'Introduces the browsable list: one button per service, newest first, and a ' +
      'further page when the server says there is one. No counts — the rule ' +
      '`bot.admin.panels_section` states, that a figure here goes stale between the ' +
      'render and the tap. It also names the lookup command, because paging to the ' +
      'four-hundredth service is forty taps and the name a customer quotes is one ' +
      'message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_browse_none',
    description:
      'No service on this installation, or none left beyond this page. Says nobody is ' +
      'here rather than that nobody exists, because it is reachable with a cursor.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_more_button',
    description:
      'The next page of services, carrying the keyset cursor the server minted. Drawn ' +
      'only when the page says there is more AND the cursor fits Telegram’s ' +
      '64-byte callback limit; a cursor that cannot be carried is a list that ends, ' +
      'which is the safe direction.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.services_back_button',
    description: 'Returns from one service to the services section.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_customer_button',
    description:
      'Opens the customer this service belongs to. Drawn only for an administrator who ' +
      'holds `users.view`, and the customer screen charges that key again server-side ' +
      '— the button decides what is advertised, never what is allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_ambiguous',
    description:
      'The typed name belongs to more than one service in this tenant, so the lookup ' +
      'answers with the matches instead of picking one. `services_panel_provider_' +
      'username_key` is unique per PANEL, not per tenant, and two panels of one tenant ' +
      'may point at different machines — so one name legitimately names two accounts. ' +
      'Choosing the newest silently would put suspend and terminate buttons on an ' +
      'arbitrary one of them, which is the wrong customer’s service under a right ' +
      'answer’s heading. No action is offered on this screen: it only routes to a ' +
      'detail, and the detail names the panel and the customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.service_usage',
    description:
      'The lookup command was sent without a readable argument. Repeats the syntax, ' +
      'which now accepts EITHER the internal id or the provider username, rather than ' +
      'opening a prompt for the missing one: a prompt that outlives its question ' +
      'swallows the next unrelated message (INCIDENT-FIN-001).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customers_button',
    description:
      'Opens the customers section of the management panel. Drawn only for an ' +
      'administrator who holds `users.view`, and the section charges that key again ' +
      'server-side — the button decides what is advertised, never what is allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customers_section',
    description:
      'Introduces the customer list: one button per customer, oldest first, a further ' +
      'page when the server says there is one, and the exact syntax of the lookup ' +
      'command. No counts, for the reason `bot.admin.panels_section` gives — a figure ' +
      'here goes stale between the render and the tap. The lookup is a COMMAND ' +
      'carrying its argument rather than a prompt that captures the next message: ' +
      'INCIDENT-FIN-001 is a captured prompt swallowing an ordinary message and ' +
      'overwriting a production gateway setting.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customers_none',
    description:
      'No customer has ever contacted this installation. States it rather than ' +
      'rendering an empty list, because an empty list of buttons is indistinguishable ' +
      'from a list that failed to load.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customers_more_button',
    description:
      'The next page of customers, carrying the keyset cursor the server minted. The ' +
      'same rule `bot.admin.panels_more_button` states: drawn only when the page says ' +
      'there is more, and a cursor that cannot be carried is a list that ends.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customers_back_button',
    description: 'Returns from one customer to the first page of the list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_detail',
    description:
      'One customer, as an administrator sees them in Telegram. Carries the numeric ' +
      'Telegram id (which is the handle a support conversation quotes), the Telegram ' +
      'username, the name Telegram reported, the status from the frozen vocabulary, ' +
      'the operator note recorded with a block, and when they were first and last ' +
      'heard from. It carries NO wallet balance, no order, no service, no ' +
      'subscription reference and no provider username: each of those is a different ' +
      'permission, and this message is forwardable.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'telegramId',
        type: 'STRING',
        description: 'The numeric Telegram account id — this customer’s identity here.',
        required: true,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description:
          'The Telegram username, or a dash. Not an identifier: a customer may change ' +
          'it at will, which is why the id above is what an operator quotes.',
        required: true,
        repeatable: false,
      },
      {
        token: 'name',
        type: 'STRING',
        description: 'The name Telegram reported, or a dash. Also not an identifier.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'ACTIVE or BLOCKED, from `CUSTOMER_STATUSES`. There is no third.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description:
          'The operator note recorded when this customer was blocked, or a dash. An ' +
          'operator note, never shown to the customer, and cleared by an unblock so a ' +
          'stale reason cannot read as current.',
        required: true,
        repeatable: false,
      },
      {
        token: 'firstSeen',
        type: 'DATETIME',
        description: 'When this installation first heard from them.',
        required: true,
        repeatable: false,
      },
      {
        token: 'lastSeen',
        type: 'DATETIME',
        description:
          'When it last did. Written on every contact, and never allowed to move ' +
          'backwards — see `drizzle-customer.repository.ts`.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_gone',
    description:
      'ONE answer for an id that is unknown, malformed, or another tenant’s — the rule ' +
      '`bot.admin.panel_gone` states. Nobody holding an id may learn whether it names ' +
      'anything on this installation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_block_button',
    description:
      'Blocks this customer. Drawn only for an administrator who holds `users.block`, ' +
      'and `CustomerService.block` charges that key again inside the writing ' +
      'transaction — the missing button is a courtesy, never the enforcement.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_unblock_button',
    description: 'Lifts a block. The same permission and the same machinery, reversed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_status_changed',
    description:
      'Names the status the customer now HOLDS rather than the button that was ' +
      'pressed, so a redelivered update reads as the state it found instead of ' +
      'claiming a second change. The same property `bot.admin.admin_status_changed` ' +
      'has, for the same reason.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'telegramId',
        type: 'STRING',
        description: 'Which customer, by the id an operator quotes.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'ACTIVE or BLOCKED — what holds now.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_block_ask',
    description:
      'The confirmation before anything is written (WP10G): names the customer and says a ' +
      'reason will be asked for and shown to them. A block cannot be silent.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_block_reason_prompt',
    description:
      'Asks for the mandatory reason of a block from the customers section. Only this ' +
      'administrator\u2019s next plain message, for a few minutes, is read as it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the capture stays open.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_block_confirm',
    description:
      'Restates the typed reason and offers the one button that blocks. The typed text alone ' +
      'never changes a customer.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'The reason as it will be stored and shown to the customer.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_block_already',
    description:
      'The customer was already blocked when the confirm ran: the stored reason was not ' +
      'overwritten, and nothing changed. Truthful about the state found.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_block_cancelled',
    description: 'The block from the customers section was abandoned; the customer is untouched.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_block_expired',
    description: 'The reason capture expired before it was confirmed; nothing was blocked.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_unblock_ask',
    description:
      'The confirmation before an unblock is written (WP10G). No reason is asked for: the ' +
      'stored one is cleared by the unblock.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer\u2019s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.customer_unblock_confirm_button',
    description: 'The one button that unblocks. Produced by the confirmation alone.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.customer_usage',
    description:
      'The lookup command was sent without a readable Telegram id. Repeats the syntax ' +
      'rather than opening a prompt for the missing argument, which is the whole ' +
      'reason it is a command: a prompt that outlives its question swallows the next ' +
      'unrelated message (INCIDENT-FIN-001).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * WP5 — the categories section of the Telegram management panel.
   *
   * Every write here is `ProductCategoryService`, the same service the Web Admin's
   * `/product-categories` routes call, so these keys are the WORDS for outcomes that
   * service decides and never a second statement of its rules. Text an operator
   * authors — a name, an emoji — travels as a COMMAND carrying its argument, never as
   * a prompt that captures the next message (INCIDENT-FIN-001).
   */
  // --- Spec §7: the client apps section and the tutorial video wizard ---------------
  {
    key: 'bot.admin.apps_button',
    description:
      'Spec §7: opens the client apps section of the management panel, where a tutorial video is set. Drawn for an administrator who holds `client_apps.view`; setting or deleting a video charges `client_apps.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.apps_section',
    description:
      'Spec §7: the client apps section — a heading over one button per app, each named by the app.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.apps_empty',
    description:
      'Spec §7: the client apps section when the installation has no app entry yet (they are created in the Web Admin).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_detail_video',
    description:
      'Spec §7: one app in the management panel, when a tutorial video is stored for this bot. Carries «تنظیم ویدیو» (replace), delete and back.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_detail_no_video',
    description:
      'Spec §7: one app in the management panel, when no tutorial video is stored for this bot. Carries «تنظیم ویدیو» and back.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_video_set_button',
    description:
      'Spec §7: «تنظیم ویدیو» — opens the bounded prompt that reads the next video the administrator sends as this app’s tutorial.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_video_delete_button',
    description: 'Spec §7: asks to delete this app’s tutorial video. Deletes nothing by itself.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_video_delete_ask',
    description: 'Spec §7: the confirmation before a tutorial video is deleted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_video_delete_confirm_button',
    description: 'Spec §7: confirms deleting the tutorial video.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_video_prompt',
    description:
      'Spec §7: asks the administrator to send the tutorial video now, as a video message; says the request expires. Carries the cancel button.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
      {
        /*
         * Batch 2026-10-10 (brief C3): the window from `CLIENT_APP_VIDEO_CAPTURE_TTL_MS`,
         * instead of a «۱۵» written into the text. OPTIONAL, so every stored override (which
         * cannot carry it) still validates; an old release leaves it literal — see
         * `docs/deployment.md`.
         */
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the request stays open, in whole minutes.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_video_cancel_button',
    description: 'Spec §7: cancels the open «send the video» prompt. Stores nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_video_saved',
    description:
      'Spec §7: the video was stored as this app’s tutorial (a first one or a replacement).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_video_deleted',
    description: 'Spec §7: the tutorial video was deleted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name, with its icon when the operator set one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.app_video_cancelled',
    description: 'Spec §7: the «send the video» prompt was cancelled; nothing was stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_video_stale',
    description:
      'Spec §7: a video arrived, or a prompt button was tapped, with no open prompt — expired, cancelled, superseded or never opened. Nothing was stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.description_capture_done',
    description:
      '«ارسال توضیح از تلگرام»: the administrator’s message was captured as the product’s description and is waiting in the Web Admin page, where they still press Save.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product’s title.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.description_capture_expired',
    description:
      '«ارسال توضیح از تلگرام»: the administrator sent a message after the ten-minute request ran out. Nothing was captured.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.description_capture_denied',
    description:
      '«ارسال توضیح از تلگرام»: the sender no longer holds the permission to edit products. Nothing was captured and the request stays as it was.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.description_capture_rejected',
    description:
      '«ارسال توضیح از تلگرام»: the message cannot be a description (empty once trimmed, or longer than a description may be). The request stays open for another message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.apps_back_button',
    description: 'Spec §7: back to the client apps section.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_back_button',
    description: 'Spec §7: back to the app’s own screen.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.app_not_found',
    description: 'Spec §7: the app a management-panel button named no longer exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_button',
    description:
      'Opens the categories section. Drawn for an administrator who holds ' +
      '`catalog.view`; every write inside it charges `catalog.edit` in the service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_section',
    description:
      'Introduces the operator category list: one button per category in the order ' +
      'customers see them, each labelled with its status and visibility, and the exact ' +
      'syntax of the command that creates one. Every category is listed here, empty ' +
      'or hidden or inactive — this is the operator list, not the customer one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_none',
    description:
      'This tenant has no category at all. Names the create command, because a ' +
      'product cannot be sold until it is filed under one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_next_button',
    description: 'The next page of the category list. Drawn only when one exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_previous_button',
    description: 'The previous page of the category list. Drawn only past the first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.categories_back_button',
    description: 'Returns to the category list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_detail',
    description:
      'One category as an operator sees it, and the syntax of the two commands that ' +
      'edit its text. The product count is EVERY product filed under it, active or ' +
      'not — the number that decides whether it may be deleted — and is read when the ' +
      'screen is drawn; the delete re-counts under a lock rather than trusting it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'id',
        type: 'STRING',
        description:
          'The category id, printed so an operator can copy it into the rename and ' +
          'emoji commands. Not a secret: it names a row this administrator can read.',
        required: true,
        repeatable: false,
      },
      {
        token: 'name',
        type: 'STRING',
        description: 'The name customers see.',
        required: true,
        repeatable: false,
      },
      {
        token: 'emoji',
        type: 'STRING',
        description: 'The emoji shown before the name, or a dash when there is none.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description:
          'ACTIVE or INACTIVE. INACTIVE means nothing in it can be bought, including ' +
          'by a direct link, and is re-checked when an order is confirmed.',
        required: true,
        repeatable: false,
      },
      {
        token: 'visibility',
        type: 'STRING',
        description:
          'VISIBLE or HIDDEN. HIDDEN means unlisted but still orderable by direct ' +
          'reference — a different question from status.',
        required: true,
        repeatable: false,
      },
      {
        token: 'products',
        type: 'NUMBER',
        description: 'How many products are filed under it, whatever their status.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.category_gone',
    description:
      'ONE answer for a category id that is unknown, malformed or another tenant’s — ' +
      'the rule `bot.admin.panel_gone` states.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_activate_button',
    description: 'Makes the category ACTIVE. Drawn only for `catalog.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_deactivate_button',
    description:
      'Makes the category INACTIVE: nothing in it can be bought, including by a direct ' +
      'link. Drawn only for `catalog.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_show_button',
    description: 'Lists the category to customers again. Drawn only for `catalog.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_hide_button',
    description:
      'Unlists the category. Its products stay orderable by direct reference. Drawn ' +
      'only for `catalog.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_up_button',
    description: 'Moves the category one place earlier. Not drawn for the first one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_down_button',
    description: 'Moves the category one place later. Not drawn for the last one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_delete_button',
    description:
      'Asks before deleting. Opens a confirmation rather than acting, the ask-then-act ' +
      'shape every destructive admin action on this surface has.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_delete_ask',
    description:
      'The confirmation before a delete. Drawn only for an empty category; the delete ' +
      'itself re-counts under a lock and refuses if a product arrived in between.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The category about to be deleted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.category_delete_confirm_button',
    description: 'Deletes the category. Produced by the confirmation screen alone.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_deleted',
    description:
      'The category was deleted. Orders placed under it keep its name, because an ' +
      'order carries a snapshot rather than a reference.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The name it had.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.category_not_empty',
    description:
      'The delete was refused because the category still holds products. The count ' +
      'is the one the service took under the category lock, not the one on the screen ' +
      'the operator tapped from.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'products',
        type: 'NUMBER',
        description: 'How many products are still filed under it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.category_usage',
    description:
      'A category command was sent without a readable argument, or the service refused ' +
      'the name or emoji it carried. Repeats the syntax of all three commands rather ' +
      'than opening a prompt for what was missing (INCIDENT-FIN-001).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_products_button',
    description:
      'Opens the product list from which a product is moved into another category. ' +
      'Drawn only for `catalog.edit`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_products',
    description:
      'Introduces the product list for reassignment. Each button names the product and ' +
      'the category it is in now; a dash means it is in none, which is a product no ' +
      'customer can buy until it is filed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_products_none',
    description: 'There is no product on this page — none at all, or the list ended.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_products_more_button',
    description: 'The next page of products. Drawn only when the server says one exists.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_pick',
    description:
      'Asks which category to move one product into. The buttons are every category ' +
      'except the one it is in now.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product title.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: 'The category it is in now, or a dash when it is in none.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.category_pick_none',
    description: 'There is no OTHER category to move this product into. Names the create command.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.category_moved',
    description:
      'A product now lives in another category. Orders already placed keep the ' +
      'category they were bought under, because an order carries a snapshot.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product title.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: 'The category it is in now.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.product_gone',
    description:
      'ONE answer for a product id that is unknown, malformed or another tenant’s — ' +
      'the rule `bot.admin.panel_gone` states.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.section',
    description:
      'The administrator section: the roster, and the exact syntax of the two commands ' +
      'it accepts. Commands rather than a prompt that captures the next message: ' +
      'INCIDENT-FIN-001 is a captured prompt swallowing an ordinary message and ' +
      'overwriting a production gateway setting, and a command carries its argument in ' +
      'the same message. The roster is EVERY administrator rather than only the ' +
      'Telegram-bound ones, because an administrator an operator most needs to find on ' +
      'this surface \u2014 one to disable \u2014 is exactly the one who may hold no binding.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'shown',
        type: 'NUMBER',
        description:
          'How many administrators the buttons below carry. A Telegram inline ' +
          'keyboard has a size limit, so the rows are bounded; the count is printed ' +
          'rather than left implicit because a silently truncated list reads exactly ' +
          'like a complete one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'NUMBER',
        description:
          'How many there are. Equal to `shown` unless the bound was reached, which ' +
          'is what tells an operator to finish the job in the Web Admin rather than ' +
          'conclude the roster ends here.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.admins_none',
    description:
      'No administrator on this installation has Telegram access yet. Names where one is ' +
      'created \u2014 the Web Admin \u2014 because this product will not invent an administrator ' +
      'with no credentials in order to keep a menu shorter.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.admin_detail',
    description:
      'One administrator, as another administrator sees them in Telegram. Carries the ' +
      'username, the display name, the status from the frozen vocabulary, the role keys ' +
      'and whether a Telegram account is bound. It carries NO password, no hash, no ' +
      'masked stand-in for one, no session, and no IP or user agent from a session row: ' +
      'a credential must never cross this surface, and a forwardable message naming ' +
      'where an administrator signs in from is most of the way to finding them.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The administrator, by the name they sign in with.',
        required: true,
        repeatable: false,
      },
      {
        token: 'displayName',
        type: 'STRING',
        description: 'The name an operator gave them, which is not an identifier.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description:
          'ACTIVE or DISABLED, as the frozen vocabulary spells it. There is no third ' +
          'status and no deletion: `audit_logs` references administrators and refuses ' +
          'DELETE, so disabling is this product\u2019s answer.',
        required: true,
        repeatable: false,
      },
      {
        token: 'roles',
        type: 'STRING',
        description:
          'The role KEYS, joined. Keys rather than display names because `/role` takes a ' +
          'key, so what is shown is what can be typed back.',
        required: true,
        repeatable: false,
      },
      {
        token: 'telegram',
        type: 'STRING',
        description:
          'Whether a Telegram account is bound, and which numeric id when one is \u2014 the ' +
          'id is not a secret and is what `/link` and a revocation both name.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.admin_enable_button',
    description:
      'Returns a disabled administrator to ACTIVE. Their roles and their Telegram ' +
      'binding were never removed by disabling, so this restores exactly what they had.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.admin_disable_button',
    description:
      'Disables an administrator: every permission empties and every live session stops ' +
      'being one on the next request. Refused for the caller themselves and for the ' +
      'last remaining owner, by the same service the Web Admin calls.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.admin_status_changed',
    description:
      'The administrator\u2019s status is now what the button asked for. Names the status ' +
      'rather than the button pressed, so a replayed tap reads as the state it found ' +
      'rather than as a second change.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The administrator whose status this is.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'ACTIVE or DISABLED, as the frozen vocabulary spells it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.admin_gone',
    description:
      'The administrator behind that button is not one this caller may see. ONE answer ' +
      'for unknown, another tenant\u2019s and malformed alike \u2014 telling them apart would ' +
      'let anybody holding an id learn whether it names anything.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.revoke_button',
    description:
      'Removes one administrator\u2019s Telegram access from their detail screen. Their ' +
      'account, their roles and their Web Admin sign-in are untouched: this ends a ' +
      'CHANNEL, not an identity.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.admins_back_button',
    description: 'Returns from one administrator to the roster.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.linked',
    description: 'A Telegram account is now bound to that administrator.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The administrator\u2019s username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.revoked',
    description: 'That administrator no longer has Telegram access.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The administrator\u2019s username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.roles_set',
    description: 'That administrator\u2019s roles are now these.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The administrator\u2019s username.',
        required: true,
        repeatable: false,
      },
      {
        token: 'roles',
        type: 'STRING',
        description: 'The role keys now held, already joined.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.role_web_only',
    description:
      'W16: roles are changed in the Web Admin only, where the administrator proves who they ' +
      'are first. Answers `/role` and changes nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.usage',
    description:
      'The command was not in the shape it accepts. Reprints the syntax rather than ' +
      'guessing: every argument here names either an administrator or a Telegram ' +
      'account, and a guess would bind the wrong one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refused',
    description:
      'The action was refused. ONE sentence for every refusal an administrator can reach ' +
      'here \u2014 no permission, an unknown administrator, a Telegram account already bound, ' +
      'a privilege they do not hold themselves \u2014 because the distinctions belong to the ' +
      'audit row and the error code, and a Telegram reply enumerating them would tell ' +
      'whoever holds that chat which case they hit.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.receipt_awaiting',
    description:
      'Sent to each administrator with Telegram access who may decide a receipt, when one ' +
      'is filed. Carries the reference and the amount so a reviewer knows what is ' +
      'waiting, and no media: the files are in the queue, which is the durable record \u2014 ' +
      'this is the poke.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment reference the customer quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The payable amount.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.insufficient',
    description:
      'Shown when a wallet settlement is refused for want of funds. Carries the ' +
      'shortfall rather than the balance, because the shortfall is what the customer ' +
      'has to act on.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'shortfall',
        type: 'MONEY',
        description: 'How much more is needed.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.manual_instructions',
    description:
      'How to pay out of band, and how to submit the evidence. The instructions ' +
      'themselves are tenant copy — this installation ships no bank details and ' +
      'invents none. R10 B6: the amount to transfer is shown in RIAL (`{amountRial}`, required) with Toman beside it, as the card-to-card invoice (`transfer_instructions`, R8 A2) shows it; `{total}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'total',
        type: 'MONEY',
        description:
          'The amount to transfer (the payable). Since R10 B6 the default text shows `{amountRial}` instead; this stays supplied for an override written for the earlier text.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R10 B6: the amount to TRANSFER (the payable: the principal plus the customer fee when the route charges one) in RIAL, in Persian digits grouped by thousands (`۲٬۵۰۰٬۰۰۰`) and with no unit, which the body writes — the figure the card-to-card invoice shows. Display only.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R10 B6: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The reference the customer must quote.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.transfer_instructions',
    allowsDirectCustomEmoji: true,
    description:
      'The invoice: heading, invoice id, payable amount, the destination lines, then ' +
      'the tenant-editable instructions. R8 A2: the default body is the owner-approved card ' +
      'invoice — the amount to transfer in RIAL (`{amountRial}`), Toman beside it, the ' +
      'destination, the deadline\u2019s time, the tracking code, and no fee breakdown; ' +
      'TELEGRAM_HTML since R8 so the amount is bold (`legacyPlainOverrides`: an override saved ' +
      'as plain text still renders as plain text). Carries the destination the payment was ' +
      'ISSUED against. R6 item 4: when the card-to-card route charges a customer fee, the ' +
      'amount without the fee and the fee are shown apart, and `{total}` is the PAYABLE — ' +
      'what must be transferred. ' +
      'Supersedes bot.payment.manual_instructions, which is kept for payments created ' +
      'before a destination existed. {destination} is composed from the payment\u2019s ' +
      'frozen snapshot through the four bot.payment.destination.* keys, so a line whose ' +
      'field the tenant never configured is not composed at all \u2014 an optional ' +
      'placeholder could not do that, because an absent one renders as a literal ' +
      '{token}.',
    format: 'TELEGRAM_HTML',
    legacyPlainOverrides: true,
    placeholders: [
      {
        token: 'destination',
        type: 'STRING',
        description: 'The bank, holder, card and Sheba lines, already rendered.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description:
          'The amount to TRANSFER: the payment\u2019s payable \u2014 the principal plus the customer fee when the route charges one, else the principal.',
        required: false,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'R6 item 4: the order or top-up amount without the customer fee, shown only when a fee applies. A line holding only it is dropped otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description:
          'R6 item 4: the customer fee snapshotted on this payment, shown only when above zero. A line holding only it is dropped otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'The reference the customer must quote.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the amount to TRANSFER (the payable: the principal plus the customer fee when the route charges one) in RIAL, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the payment’s deadline, in the tenant’s zone (`11:10`). A line holding only it is dropped for a payment with no deadline.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * Four line keys rather than four placeholders on the message above.
   *
   * Each is one field of the frozen destination snapshot, rendered only when that field
   * is present. An optional placeholder cannot express that: `renderTemplateBody`
   * substitutes only the tokens it is given and leaves the rest exactly as written, so a
   * tenant who configured no Sheba would send the literal `{sheba}` to a customer.
   *
   * They are tenant-overridable like every other key here, which is the point — a
   * tenant who writes «به نام» where another writes
   * «صاحب حساب» changes one line and
   * nothing else. The token is `value` on all four rather than `card`, `sheba` and so on,
   * because the four are one shape and four differently-named declarations would be four
   * things to keep in step for no gain.
   */
  {
    key: 'bot.payment.destination.bank',
    description: 'One line of the transfer destination. The bank the account is held at.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The field, taken from the payment’s frozen snapshot.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.destination.holder',
    description: 'One line of the transfer destination. The name the account is in.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The field, taken from the payment’s frozen snapshot.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.destination.card',
    description:
      'One line of the transfer destination. The sixteen-digit card number, unseparated so it pastes into a banking app.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The field, taken from the payment’s frozen snapshot.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.destination.sheba',
    description:
      'One line of the transfer destination. The Sheba — IR and twenty-four digits. The one field an account may not have.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The field, taken from the payment’s frozen snapshot.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.copy_card_button',
    description:
      'Label on the button that copies the card number to the customer\u2019s clipboard. ' +
      'A Telegram CopyTextButton \u2014 it carries no callback data, reaches no handler ' +
      'and performs no action on the server.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.copy_amount_button',
    description:
      'Label on the button that copies the amount, as bare digits with no separators ' +
      'and no currency word, so it pastes into a banking app. Also a CopyTextButton.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.copy_transfer_amount_button',
    description:
      'R6 item 2: label on the TonPays card invoice button that copies the EXACT amount to ' +
      'transfer, as bare digits with no separators and no unit. R8 A2: the digits are RIAL, and ' +
      'the manual card-to-card invoice uses the same button. A CopyTextButton: it reaches no ' +
      'handler and performs no action on the server.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.switch_card_button',
    description:
      'R4 A1: on the card-to-card invoice, while more than one receiving card is enabled. ' +
      'The tap edits the same invoice to show the NEXT enabled card; the payment, its amount ' +
      'and its tracking code stay the same, and the card shown is recorded on the payment.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.switch_card_cooldown',
    description:
      'R5C-1: the notice (a toast on the tapped button) when «🔄 تغییر شماره کارت» is pressed ' +
      'again before payments.card_switch_cooldown_seconds has passed since the last switch. ' +
      'Names the seconds remaining, rounded up, computed on the server. The invoice is left ' +
      'exactly as it is.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'seconds',
        type: 'NUMBER',
        description: 'Whole seconds until another switch is accepted, rounded up; at least 1.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.switch_card_refused',
    description:
      'R5C-1: the notice (a toast on the tapped button) when «🔄 تغییر شماره کارت» is pressed ' +
      'on a payment that has used its switches or its distinct cards. One sentence for both ' +
      'limits, so it is not an oracle for how many cards exist. The invoice is redrawn without ' +
      'the button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.wallet_button',
    description:
      'The label on the button a customer presses to pay for an order from their ' +
      'wallet balance. A button label is customer-facing text like any other, so it ' +
      'is a key rather than a literal in a surface — the reason ' +
      '`bot.order.confirm_button` exists, applied to the pair of buttons the payment ' +
      'choice needs. It carries no amount: the figure a customer is agreeing to is in ' +
      '`bot.order.awaiting_payment`, and repeating it on a button is a second place ' +
      'for it to disagree.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.manual_button',
    description:
      'The label on «🧾 ثبت پرداخت», the button that opens the payment-method selector for ' +
      'an order. It lists every route offered for the order (card-to-card, each external ' +
      'route) and pays nothing itself; it is NOT card-to-card. The key keeps its name ' +
      'because renaming a template key strands tenant overrides. A key rather than a ' +
      'literal, for the reason `bot.payment.wallet_button` gives.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.retry_button',
    description:
      'R12 F3: «پرداخت دوباره» under the rejected-payment and expired-payment notices. Opens the order’s payment-method selector (or the wallet top-up for a top-up payment); it pays nothing itself and re-decides on the tap whether the order may still be paid.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.request_unavailable',
    description:
      'The truthful generic refusal, for the causes a customer can neither act on nor ' +
      'be told apart: the installation has stopped accepting work, a row the command ' +
      'needs is not there, or a financial refusal arrived without the figure that ' +
      'makes its own reply renderable. It exists because an UNMAPPED refusal code ' +
      'makes `refusal` rethrow and the webhook swallow it, which answers the customer ' +
      'with silence — the F5R-12 class. Says nothing was charged, because in every ' +
      'case that reaches it the transaction rolled back.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.unconfigured',
    description:
      'Shown when a customer chooses a payment method this installation has not ' +
      'configured. Names the situation rather than failing silently.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.received_for_review',
    description:
      'The answer to a customer pressing “I have sent it” on the message that gave ' +
      'them the reference. It must be careful about WHOSE claim it repeats: nothing has ' +
      'been received, nothing has been verified, and an operator has yet to look at a ' +
      'bank statement. What is true is that the customer’s claim is on record and ' +
      'somebody will check it, and the sentence says exactly that. A wording along the ' +
      'lines of “your payment was confirmed” would be the legacy receipt ' +
      'review’s defect in a message — `PRBR-004`, where “receipt” and ' +
      '“payment” name one record and nobody can tell a claim from a check.',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * Roadmap E6: the payment's tracking code, so the one code the customer quotes stays
       * in the chat after the message that first carried it is edited away. OPTIONAL, so an
       * override written before it stays valid; every producer supplies it.
       */
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`).',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.sent_button',
    description:
      'The label on the button a customer presses to say they have sent the transfer AND ' +
      'to start sending its receipt. A key rather than a literal, for the reason ' +
      '`bot.payment.wallet_button` gives. It sits beside `bot.payment.cancel_button` on ' +
      'the instructions message and is the opposite action, so the two labels must be ' +
      'impossible to confuse at a glance. ' +
      'The Payment UX addendum fixes the seeded label as one button naming both halves, ' +
      'not two buttons: the tap records the customer\u2019s claim and opens the upload ' +
      'window in one transaction, so a label naming only one of them would describe half ' +
      'of what the tap does. It still settles nothing \u2014 ' +
      '`bot.payment.receipt_prompt` is the answer, and confirmation remains an ' +
      'operator\u2019s under `receipts.review`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.receipt_prompt',
    description:
      'The answer to that tap. It has to carry two facts at once and neither may be ' +
      'dropped: the claim is on record and a person will check it, AND the customer may ' +
      'now send the receipt. The copy asks for an image; a document is still accepted, ' +
      'because refusing one would be a contract change of its own. The minutes are a token ' +
      'rather than a number ' +
      'in the sentence, so `RECEIPT_CAPTURE_MINUTES` and the text cannot disagree. ' +
      'Nothing here says the payment was received \u2014 the caution ' +
      '`bot.payment.received_for_review` records applies word for word.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'This reply EDITS the invoice message, so without it the code the invoice carried ' +
          'would vanish from the chat. Optional: a line holding only it is dropped when absent.',
        required: false,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description:
          'How long the upload window stays open, in minutes. The lesser of ' +
          '`RECEIPT_CAPTURE_MINUTES` and what is left of the payment\u2019s own deadline.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.receipt_received',
    description:
      'The answer to the FIRST receipt filed for a payment, sent as a new message after ' +
      'the invoice is edited into its final, button-less state. It confirms the file ' +
      'arrived and says a reviewer will look at it \u2014 it must not say the payment is ' +
      'confirmed, for the reason `bot.payment.received_for_review` gives at length. It is ' +
      'sent at most once per payment: a redelivered update, the same file again or a ' +
      'further receipt sends nothing new.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.receipt_not_expected',
    description:
      'The answer to an image or a document sent when no upload window is open. It names ' +
      'the situation and the remedy \u2014 open an invoice and tap the button \u2014 ' +
      'rather than silently consuming the file. `INCIDENT-FIN-001` is the alternative: a ' +
      'message swallowed by a prompt nobody remembered asking.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.receipt_expired',
    description:
      'The answer to a file that arrived after its window closed. Distinct from ' +
      '`bot.payment.receipt_not_expected` because the customer did what they were asked ' +
      'and the remedy is to tap the button again, which that sentence does not say.' +
      ' Roadmap E6: the reply carries that button itself while the payment is still ' +
      'pending, so the remedy the sentence names is under it rather than on a message the ' +
      'prompt already edited away.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.receipt_limit',
    description:
      'The answer to a receipt beyond `PAYMENT_RECEIPT_MAX_PER_PAYMENT`. It says the ones ' +
      'already sent are what the reviewer sees, because a customer who is not told that ' +
      'sends more.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'limit',
        type: 'NUMBER',
        description: 'How many receipts one payment may hold.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.window_too_short',
    description:
      'Shown when a customer chooses to pay out of band with too little of the order\u2019s ' +
      'own window left to do it in. It does NOT invite them to hurry: the remedy is a new ' +
      'order, because the one they are looking at is minutes from expiring and a transfer ' +
      'against it could not be confirmed afterwards.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.cancel_button',
    description:
      'The label on the button a customer presses to withdraw a pending out-of-band ' +
      'payment they started and decided not to make. A key rather than a literal, for ' +
      'the reason `bot.payment.wallet_button` gives. It exists because until this ' +
      'release a customer who changed their mind had exactly one option \u2014 never ' +
      'pay \u2014 and the payment stayed PENDING for ever with its reference live.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.cancel_confirm',
    description:
      'The question between the cancel button and the withdrawal itself. It must say the ' +
      'two things the customer cannot take back: the quoted reference stops being valid, ' +
      'and there is no way to undo it \u2014 a transfer sent against that reference ' +
      'afterwards cannot be matched to anything. The service detail\u2019s termination ' +
      'question is the same shape and exists for the same reason: a destructive tap that ' +
      'is one mis-touch away from a message the customer reads every time they open the ' +
      'chat is not a decision they have made.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'This reply EDITS the invoice message, so without it the code the invoice carried ' +
          'would vanish from the chat. Optional: a line holding only it is dropped when absent.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.order_code_line',
    description:
      'PR-C: the one order-code line, «کد سفارش: …», prepended at render time to a TENANT ' +
      'OVERRIDE of the pre-invoice (`ORDER_CODE_LINE_KEYS`) whose body does not carry ' +
      '{orderCode} — an override saved before the pre-invoice carried the code. The stored ' +
      'override is never rewritten; a default body, or an override that already carries ' +
      '{orderCode}, never gets it, so the code is shown exactly once.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'orderCode',
        type: 'STRING',
        description: 'The order\u2019s 8-character public code, `orderCodeOf` of the order.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tracking_code_line',
    description:
      'FIX-02: the one tracking-code line, «کد پیگیری پرداخت: …», appended at render time to a ' +
      'TENANT OVERRIDE of an invoice template (`TRACKING_CODE_LINE_KEYS`) whose body does not ' +
      'carry {reference} — an override saved before the invoices required the code. The ' +
      'stored override is never rewritten; a default body, or an override that already ' +
      'carries {reference}, never gets it, so the code is shown exactly once.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment’s public tracking code, `paymentTrackingCode` of the payment.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.cancel_confirm_button',
    description:
      'The one button that carries the destructive prefix, answering ' +
      '`bot.payment.cancel_confirm`. A key rather than a literal, for the reason ' +
      '`bot.payment.wallet_button` gives.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.cancelled',
    description:
      'Confirms that a pending payment was withdrawn and that the quoted reference is ' +
      'no longer good. It does NOT say the order is gone: a withdrawal closes the ' +
      'payment and leaves the order open until its own deadline, so the customer may ' +
      'still pay by another method within the window.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.rejected',
    description:
      'Tells a customer an operator reviewed their manual transfer and did not accept ' +
      'it. Sent by the customer notification lane, not as a reply \u2014 the rejection ' +
      'happens while the customer is not looking. Says the payment is closed and the ' +
      'order is not: a rejection leaves the order open until its own deadline, so the ' +
      'customer may transfer again or pay from their wallet within the window. Carries the ' +
      'reviewer\u2019s mandatory reason (File 01 \u00a77).',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * OPTIONAL, so an override written before it stays valid. Not a producer payload
       * (ADR 0030 \u00a71): the lane READS it from the payment the notification names, as it
       * reads the refund and credit figures. A dash for a rejection that has no reason \u2014
       * one recorded before the reason was mandatory.
       */
      {
        token: 'reason',
        type: 'STRING',
        description: 'Why the reviewer rejected the transfer, as they typed it, or a dash.',
        required: false,
        repeatable: false,
      },
      /*
       * Roadmap E6: the payment's tracking code, so the one code the customer quotes stays
       * in the chat after the message that first carried it is edited away. OPTIONAL, so an
       * override written before it stays valid; every producer supplies it.
       */
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`).',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.expired',
    description:
      'Tells a customer the payment window closed with nothing confirmed. Sent by the ' +
      'customer notification lane. Distinct from `bot.payment.rejected` because no ' +
      'person judged anything \u2014 a deadline passed \u2014 and a customer told ' +
      '"rejected" for a lapsed window would reasonably think somebody looked at it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      /*
       * Roadmap E6: the payment's tracking code, so the one code the customer quotes stays
       * in the chat after the message that first carried it is edited away. OPTIONAL, so an
       * override written before it stays valid; every producer supplies it.
       */
      {
        token: 'reference',
        type: 'STRING',
        description: 'The payment\u2019s tracking code (`payments.reference`).',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.withdraw_under_review',
    description:
      'Answers a customer who asked to withdraw a transfer they have ALREADY SENT A RECEIPT ' +
      'for (Payment File 02 \u00a79: a submitted receipt leaves review only through an ' +
      'administrator\u2019s decision). About the PAYMENT, so it is true of a wallet top-up as well ' +
      'as of an order \u2014 `bot.order.transfer_under_review` speaks of cancelling an order, ' +
      'which a top-up does not have.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.transfer_under_review',
    description:
      'Shown when a customer tries to pay an order from their wallet after saying they ' +
      'had already sent a transfer for it. Nothing was debited. Says the transfer is ' +
      'waiting for review and that the review decides the order, so the customer does not ' +
      'pay twice. Distinct from `bot.order.transfer_under_review`, which answers a ' +
      'CANCELLATION and says the order cannot be cancelled: here the customer asked to ' +
      'pay, and a sentence about cancelling would describe something they did not do (P2).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.not_pending',
    description:
      'Shown when a customer acts on a payment that has already ended \u2014 confirmed, ' +
      'withdrawn, rejected or expired. Its own key rather than the generic ' +
      '`bot.order.unavailable`, because this is the one refusal a customer reaches by ' +
      'scrolling back to an old message and pressing a button that was live when it was ' +
      'sent; telling them the thing is unavailable reads as a fault, and telling them it ' +
      'is no longer pending reads as what happened.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.list_empty',
    description: 'Shown when the customer has no services.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.list_heading',
    description:
      'Introduces the list of services a customer owns. Separate from ' +
      '`bot.catalog.heading` because the two lists are different things: one is what a ' +
      'customer could buy, the other what they already have, and a tenant will word ' +
      'them differently. The list itself is buttons, so this key carries no ' +
      'placeholders \u2014 a heading that interpolated a count would be a heading that ' +
      'went stale the moment a service expired between render and read.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.list_more',
    description:
      'The label on the button that shows a customer the next page of their services. ' +
      'Phase 6A. Before it, the list was a BOUND rather than a page: a customer with ' +
      'more than twenty services saw twenty and was told nothing about the rest, ' +
      'because the surface discarded the cursor the repository already returned. A ' +
      'label rather than a heading, so it carries no placeholders \u2014 a count would ' +
      'go stale between the render and the tap, and the number a customer wants is not ' +
      '"how many remain" but "is there more".',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.not_found',
    description:
      'Shown when a customer acts on a service id that is not theirs, or does not ' +
      'exist. ONE message for both, deliberately, and it is the reason this key is not ' +
      '`bot.unknown_command`: a tap on a stale button is not a typing mistake, and ' +
      'telling the two apart would let anybody holding a service id learn whether it ' +
      'exists by watching which answer they get. `getForCustomer` compares ownership ' +
      'against the row it read rather than filtering the query, so both cases already ' +
      'arrive here as the same outcome.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.resend_button',
    description:
      'The button that asks for a subscription link to be sent again. Its OWN key, ' +
      'because a button label is rendered with no values and `bot.service.subscription` ' +
      'requires a `subscriptionUrl` \u2014 using the message as the label made ' +
      '`validateTemplateValues` refuse the whole send, which is the template layer ' +
      'doing its job. It also has to be a different sentence: the label is a request ' +
      'and the message is the answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.rotate_button',
    description:
      "The button on a customer's service that asks for a new subscription link (WP6-C). " +
      'Drawn only while customer_link_rotation is on, the service is ACTIVE and its panel ' +
      'can rotate a link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.rotate_ask',
    description:
      'The confirmation screen before a customer rotates their link. Says a new link will ' +
      'be issued and has to be put into their apps, and how long until they may ask again. ' +
      'Deliberately says NOTHING about the old link: that it stops working is not proven ' +
      '(OQ-RP-07), and a customer told so would stop worrying about a link that may still ' +
      'work.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'cooldownHours',
        type: 'NUMBER',
        description:
          'services.link_rotation_cooldown_hours, as it stands when the screen is drawn.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * R11 A4 — «فقط فایل، بدون لینک ساب». On a panel with that option on, a service's
   * subscription link is never shown to its customer; these are the texts that replace
   * the ones that carry it. None of them has a link placeholder, and a test pins that.
   */
  {
    key: 'bot.service.delivered_files_only',
    description:
      'R11 A4: the delivery card on a panel set to «فقط فایل، بدون لینک ساب»: the service ' +
      'details and a line saying the connection files follow in the next messages. Carries ' +
      'NO link and is sent with no QR code. Only the username is required; a missing fact ' +
      'drops its line.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description: 'The product’s public name, frozen on the order.',
        required: false,
        repeatable: false,
      },
      {
        token: 'serviceLocation',
        type: 'STRING',
        description: 'The product’s service-location label, when configured.',
        required: false,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The plan’s validity in days; 0 is unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The plan’s traffic allowance; 0 is unlimited.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.delivered_words',
    description:
      'The delivery card of a RickPanel service whose store hands over connection words instead of a link. Carries neither; the words are shown only after the customer asks.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description: 'The product’s public name, frozen on the order.',
        required: false,
        repeatable: false,
      },
      {
        token: 'serviceLocation',
        type: 'STRING',
        description: 'The product’s service-location label, when configured.',
        required: false,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The plan’s validity in days; 0 is unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The plan’s traffic allowance; 0 is unlimited.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.words_renewed',
    description:
      'The answer to a link change where the store hands over connection words: the old words stopped working. Carries neither link nor words.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.words_button',
    description:
      'The button on a RickPanel service card that privately shows its connection words.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.words',
    description:
      'The ten connection words of the customer’s own service, in the panel’s order, and where to enter them. Shown in place of the card, in a private chat only.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'phrase',
        type: 'STRING',
        description: 'The ten connection words, in order.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.words_unavailable',
    description:
      'The panel did not confirm this service’s connection words just now. Offers no other credential.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.words_unavailable_link',
    description: 'As above, where the store also hands over the ordinary link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_renewed',
    description:
      'R11 A4: the answer to a customer’s «دریافت فایل‌های جدید» on a files-only panel, ' +
      'shown on the service card: the files were renewed, the old ones should be replaced, ' +
      'the new files follow. Carries no link. Replaces `bot.service.link_rotated` there.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.qr_caption_sublink',
    description:
      'R11 A4: the one-line caption under the plain subscription-link QR when a RickPanel ' +
      'panel is set to show BOTH QR kinds («نوع بارکد»). Carries no link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.qr_caption_singbox',
    description:
      'R11 A4: the one-line caption under the sing-box import QR when a RickPanel panel is ' +
      'set to show BOTH QR kinds («نوع بارکد»). Carries no link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_new_button',
    description:
      'R11 A4: the button on a files-only service that asks for new connection files. ' +
      'Takes the place of «تغییر لینک» (same slot, same conditions).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_new_ask',
    description:
      'R11 A4: the confirmation before new connection files are made on a files-only panel. ' +
      'Says the files are renewed and have to be replaced in the customer’s apps, and how ' +
      'long until they may ask again. Says nothing about the old files stopping (OQ-RP-07).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'cooldownHours',
        type: 'NUMBER',
        description:
          'services.link_rotation_cooldown_hours, as it stands when the screen is drawn.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.files_new_confirm_button',
    description: 'R11 A4: the button on the confirmation screen that asks for the new files.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_new_cooldown',
    description:
      'R11 A4: the refusal a customer on a files-only panel sees when they asked for new ' +
      'files too recently. Names the instant another request will be accepted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'availableAt',
        type: 'DATETIME',
        description: 'The first instant another request for this service will be accepted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.rotate_confirm_button',
    description: 'The button on the rotation confirmation screen that asks for the new link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.rotate_cooldown',
    description:
      "The refusal a customer sees when they rotated this service's link too recently. " +
      'Names the instant another rotation will be accepted, from the refusal itself, so it ' +
      "is the server's answer and not a figure the surface computed.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'availableAt',
        type: 'DATETIME',
        description: 'The first instant another rotation of this service will be accepted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.files_button',
    description:
      "The service detail's button that fetches the panel's ready-made connection files " +
      '(Package E). Drawn only when the panel can fetch them.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.file_caption',
    allowsDirectCustomEmoji: true,
    description:
      "The caption on one connection file. By default the panel's own ready-made caption, " +
      'cleaned and bounded — the source of truth since round N (F2). UX Batch 01 item 4: a ' +
      "tenant may rewrite it from the service's own facts (`FILE_CAPTION_PLACEHOLDERS`), every " +
      'one OPTIONAL — a line whose facts are all absent is dropped — and when nothing renders ' +
      'the file falls back to `bot.service.connection_file_caption`. No placeholder carries a ' +
      'credential: the panel-side client id, sub id and user id are not declared, so they ' +
      "cannot be named. PLAIN_TEXT: the panel's markup is read into Telegram formatting " +
      "entities by this installation and never parsed as HTML. Bounded by Telegram's caption " +
      'limit; a render past it is cut with an ellipsis.',
    format: 'PLAIN_TEXT',
    maxLength: TELEGRAM_CAPTION_MAX_LENGTH,
    placeholders: FILE_CAPTION_PLACEHOLDERS,
  },
  /*
   * R3 (v0.3.5 real-test fixes, items 7–9): the connection file's own caption, the
   * rotation's success message, and the refresh's failure toast.
   */
  {
    key: 'bot.service.connection_file_caption',
    allowsDirectCustomEmoji: true,
    description:
      'The caption on a connection file the panel sent WITHOUT a caption of its own: the ' +
      "service username and nothing else. Since round N (F2) the panel's own caption " +
      '(`bot.service.file_caption`) is shown whenever it gives one. PLAIN_TEXT.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * Track 3 §2: the DEFAULT body of a panel's connection-file caption, used when the panel's
   * `panel.connection_files.caption_mode` is CUSTOM and it stores no template of its own.
   */
  {
    key: 'bot.service.connection_files_caption',
    description:
      "The default caption on a panel's connection files when the panel's caption mode is " +
      'CUSTOM and the panel stores no template of its own (`panel.connection_files.' +
      'caption_template` null). Named from `CONNECTION_FILE_CAPTION_VARIABLES`, every one ' +
      'optional — a line whose facts are all absent is dropped. TELEGRAM_HTML: the body may ' +
      'carry Telegram formatting tags and every value is HTML-escaped as it is substituted; ' +
      'the result is read by the closed caption grammar (`parseCaptionMarkup`) into text and ' +
      "entities and is never handed to Telegram's HTML parser. Bounded by Telegram's caption " +
      'limit; a render past it is cut with an ellipsis at send time.',
    format: 'TELEGRAM_HTML',
    maxLength: TELEGRAM_CAPTION_MAX_LENGTH,
    placeholders: CONNECTION_FILE_CAPTION_VARIABLES,
  },
  {
    key: 'bot.service.link_rotated',
    description:
      'Sent when a customer’s link change has been applied on the SAME service: says the ' +
      'link changed, that the previous link is no longer usable (the owner’s decision, R3 ' +
      'item 9), and carries the new link. Never says a service was created. Followed by ' +
      'the new connection files where the panel provides them. Since round N (F4) a link ' +
      'change asked from the service card is answered BY that card, edited into this text ' +
      'with a way back to the card. TELEGRAM_HTML so the link is in <code> and copies on tap.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'subscriptionUrl',
        type: 'STRING',
        description: 'The NEW subscription URL, read back from the panel after the change.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.back_to_card_button',
    description:
      'The button under the link-change question (and its refusals) that puts the service ' +
      'card back in the same message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refresh_failed',
    description:
      'The short answer on the refresh button when the panel could not be read. Shown as ' +
      'the button’s own notice; the service card is left exactly as it was.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Track 3 §1: the live panel check made when a customer opens a service card. A REPLY
   * that renders state in the bot surface, never a notification-lane kind (ADR-0030 §1).
   */
  {
    key: 'bot.service.panel_missing',
    description:
      'Shown instead of the service card when the panel answered, twice, that this ' +
      'service’s account does not exist. Offers support and the way back to the list, and ' +
      'nothing else: no link, no files, no renewal. The customer’s tap changes nothing — ' +
      'the service keeps its state, nothing is deleted or refunded; an operational event ' +
      'tells an operator, who decides from the Web Admin.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.last_updated',
    description:
      'The one line under the status of a service card drawn from stored figures because ' +
      'the panel could not be read just now (timeout, rate limit, panel down, budget spent, ' +
      'or a provider with no proven read). Names when the figures were last read; never an ' +
      'error.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the panel was last read (`usage_synced_at`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.support_button',
    description: 'The button on `bot.service.panel_missing` that opens the support screen (`sp:`).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_partial',
    description:
      'Sent after the connection files that could be sent, when some formats could not be ' +
      'prepared. Names how many, never why.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'failed',
        type: 'NUMBER',
        description: 'How many formats could not be sent.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.files_unavailable',
    description:
      'The one answer when no connection file can be sent right now: none usable, the panel ' +
      'unreadable, or its budget spent. A customer can act on none of the reasons.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.files_rate_limited',
    description:
      'The panel limits how often the files may be read. Names how long to wait, from the ' +
      "panel's own Retry-After.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'seconds',
        type: 'NUMBER',
        description: 'Seconds until another request will be answered.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * Round N (F4): the service card's own status while a change is being applied, and the
   * one-line notice a card can carry about the last change asked from it.
   */
  {
    key: 'bot.service.state_working',
    description:
      'The status line of the service card while a change the customer (or an operator) ' +
      'asked for — disable, enable, a new link, a location move — is still being applied ' +
      'on the server, including while an ambiguous answer is being reconciled. The action ' +
      'buttons are withheld until the change has a final answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.status_with_notice',
    description:
      'The service card’s status value when the card also carries a one-line notice about ' +
      'the last change asked from it: the rendered status, then the notice.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'status',
        type: 'STRING',
        description: 'Rendered `bot.service.state_*`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'notice',
        type: 'STRING',
        description: 'The rendered notice, e.g. `bot.service.notice_action_failed`.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.notice_action_failed',
    description:
      'The notice on the service card when the disable, enable or link change asked from ' +
      'it definitely did not happen on the server: the service is shown as it still is. ' +
      'Replaces the separate failure message for a change asked from a card.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.detail',
    description:
      'One service, as its owner sees it. Usage and expiry come from the last ' +
      'successful sync and the message says so, because a figure with no asOf is a ' +
      'figure a customer will read as live.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description: 'The plan this service was bought as.',
        required: true,
        repeatable: false,
      },
      {
        token: 'state',
        type: 'STRING',
        description: 'The service state, already localised by the surface.',
        required: true,
        repeatable: false,
      },
      {
        token: 'usedTrafficBytes',
        type: 'BYTES',
        description: 'Traffic used, in bytes, as of the last sync.',
        required: false,
        repeatable: false,
      },
      {
        token: 'totalTrafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic allowance in bytes, or 0 for unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the service expires.',
        required: false,
        repeatable: false,
      },
      {
        token: 'syncedAt',
        type: 'DATETIME',
        description: 'When usage was last read from the provider.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.subscription',
    description:
      "The customer's subscription link. TELEGRAM_HTML so the link is rendered in " +
      '<code> and can be tapped to copy; this is the one customer-facing key where ' +
      'the format is load-bearing rather than incidental. Since round N (F4) it is also ' +
      'what «🔗 لینک اشتراک» turns the service card into, with a way back to the card.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'subscriptionUrl',
        type: 'STRING',
        description: 'The subscription URL issued by the provider.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.provisioning',
    description:
      'Shown while a service is being created on a provider. Promises a follow-up ' +
      'rather than a duration, because the duration depends on somebody else.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * The six reminders (Phase 6C). Each carries NO placeholder, deliberately.
   *
   * The customer notification lane has no payload — ADR 0030 §1 — so a single
   * "expires in {days} days" is not available, and inventing one would give a
   * background loop the ability to send a customer any string in the catalogue.
   * «سه روز» inside the sentence is the same information with none of that.
   *
   * Each one also says what to DO, because a reminder that only states a fact makes
   * the customer go and find the renew button themselves. The three usage sentences
   * deliberately do not name a figure: the percentage is the threshold that fired,
   * and a number rendered here would go stale the moment the next byte moves.
   */
  {
    key: 'bot.service.expiry_first',
    description:
      'The tenant\u2019s FIRST expiry threshold was crossed \u2014 three days by default, and ' +
      'whatever reminders.expiry_first_days says otherwise. Named for the slot rather than ' +
      'the number, because the number is a setting an operator moves.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'days',
        // A NUMBER: a count of days LEFT, whose unit the body writes and whose zero is
        // zero. DURATION_DAYS would render 0 as «نامحدود» and double the unit.
        type: 'NUMBER',
        description:
          'Whole days left when the reminder was raised, from the snapshot on the ' +
          'service_reminders row rather than re-read at send time.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the reminder was raised against.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.expiry_second',
    description: 'The second, more urgent threshold. One day by default.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'days',
        // A NUMBER: a count of days LEFT, whose unit the body writes and whose zero is
        // zero. DURATION_DAYS would render 0 as «نامحدود» and double the unit.
        type: 'NUMBER',
        description:
          'Whole days left when the reminder was raised, from the snapshot on the ' +
          'service_reminders row rather than re-read at send time.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the reminder was raised against.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.expired',
    description:
      'The service reached its own deadline. A statement of fact and an invitation to ' +
      'renew \u2014 never a claim that anything was deleted, because expiry is a Nexa-side ' +
      'lifecycle transition and the panel account is dealt with separately. Carries no ' +
      '`days`: zero days left is the fact the sentence already states.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the reminder was raised against.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.usage_first',
    description:
      'The tenant\u2019s first usage threshold: 20% of the traffic remaining (80% used) by ' +
      'default. The figures are ' +
      'PLACEHOLDERS and they are a SNAPSHOT: `service_reminders` recorded what the panel ' +
      'had last reported when the reminder was raised, so the sentence says what was true ' +
      'then rather than a number re-read at send time that would disagree with it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'usedTraffic',
        type: 'BYTES',
        description:
          'What the panel had last reported when the reminder was raised. A SNAPSHOT: ' +
          'never a figure re-read at send time, which could disagree with the threshold ' +
          'the sentence names, and never zero standing in for a figure nobody has read.',
        required: false,
        repeatable: true,
      },
      {
        token: 'totalTraffic',
        type: 'TRAFFIC_LIMIT',
        description: 'The allowance the reminder was raised against.',
        required: false,
        repeatable: true,
      },
      {
        token: 'usagePercent',
        type: 'NUMBER',
        description: 'The whole-percent figure the two above work out to.',
        required: false,
        repeatable: true,
      },
      {
        token: 'remainingTraffic',
        type: 'BYTES',
        description:
          'The measured remaining traffic in bytes, rendered in the standard traffic units.',
        required: false,
        repeatable: true,
      },
      {
        // WP-A9: the thresholds are presented as traffic REMAINING, and so is the sentence.
        token: 'remainingPercent',
        type: 'NUMBER',
        description:
          'The whole percent of the allowance still left when the reminder was raised: ' +
          'a hundred minus usagePercent, never below zero.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.usage_second',
    description: 'The second usage threshold: 10% of the traffic remaining (90% used) by default.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'usedTraffic',
        type: 'BYTES',
        description:
          'What the panel had last reported when the reminder was raised. A SNAPSHOT: ' +
          'never a figure re-read at send time, which could disagree with the threshold ' +
          'the sentence names, and never zero standing in for a figure nobody has read.',
        required: false,
        repeatable: true,
      },
      {
        token: 'totalTraffic',
        type: 'TRAFFIC_LIMIT',
        description: 'The allowance the reminder was raised against.',
        required: false,
        repeatable: true,
      },
      {
        token: 'usagePercent',
        type: 'NUMBER',
        description: 'The whole-percent figure the two above work out to.',
        required: false,
        repeatable: true,
      },
      {
        token: 'remainingTraffic',
        type: 'BYTES',
        description:
          'The measured remaining traffic in bytes, rendered in the standard traffic units.',
        required: false,
        repeatable: true,
      },
      {
        // WP-A9: the thresholds are presented as traffic REMAINING, and so is the sentence.
        token: 'remainingPercent',
        type: 'NUMBER',
        description:
          'The whole percent of the allowance still left when the reminder was raised: ' +
          'a hundred minus usagePercent, never below zero.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.usage_final',
    description:
      'The final usage threshold: 5% of the traffic remaining (95% used) by default since ' +
      'WP-A9, a hundred percent before it \u2014 a tenant that stored 100 keeps it. Says how ' +
      'little is left and offers more; it does NOT say the service stopped, because whether ' +
      'a panel cuts a customer off at the limit is the provider\u2019s behaviour and not a ' +
      'fact this installation observed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        /*
         * REQUIRED, and the only one of the four that is.
         *
         * A customer with three services who is told "one of them expires soon" has been
         * given a puzzle rather than a warning. The figures below are optional because a
         * short message without them is still a true, useful sentence; a message without
         * the name is not.
         */
        required: true,
        repeatable: true,
      },
      {
        token: 'usedTraffic',
        type: 'BYTES',
        description:
          'What the panel had last reported when the reminder was raised. A SNAPSHOT: ' +
          'never a figure re-read at send time, which could disagree with the threshold ' +
          'the sentence names, and never zero standing in for a figure nobody has read.',
        required: false,
        repeatable: true,
      },
      {
        token: 'totalTraffic',
        type: 'TRAFFIC_LIMIT',
        description: 'The allowance the reminder was raised against.',
        required: false,
        repeatable: true,
      },
      {
        token: 'usagePercent',
        type: 'NUMBER',
        description: 'The whole-percent figure the two above work out to.',
        required: false,
        repeatable: true,
      },
      {
        token: 'remainingTraffic',
        type: 'BYTES',
        description:
          'The measured remaining traffic in bytes, rendered in the standard traffic units.',
        required: false,
        repeatable: true,
      },
      {
        // WP-A9: the thresholds are presented as traffic REMAINING, and so is the sentence.
        token: 'remainingPercent',
        type: 'NUMBER',
        description:
          'The whole percent of the allowance still left when the reminder was raised: ' +
          'a hundred minus usagePercent, never below zero.',
        required: false,
        repeatable: true,
      },
    ],
  },
  /*
   * WP-A9: the two new expiry slots. The same placeholders as their siblings, read from the
   * same `service_reminders` snapshot.
   */
  {
    key: 'bot.service.expiry_early',
    description:
      'The week-out expiry warning: sent when a service has reminders.expiry_early_days ' +
      '(seven by default) or fewer days left, before the first warning. Zero days in that ' +
      'setting turns this one warning off.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: true,
      },
      {
        token: 'days',
        type: 'NUMBER',
        description:
          'Whole days left when the reminder was raised, from the snapshot on the ' +
          'service_reminders row rather than re-read at send time.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the reminder was raised against.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.expiry_day',
    description:
      'Sent on the day a service expires, once that calendar day has begun in the ' +
      'tenant\u2019s display timezone and before the deadline itself \u2014 or, for a ' +
      'deadline just after local midnight, up to twenty minutes before it. Says the ' +
      'service expires SOON and exactly when, and invites a renewal; it does not say ' +
      '\u201ctoday\u201d, which that second case would make false.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the reminder was raised against.',
        required: false,
        repeatable: true,
      },
    ],
  },
  /*
   * Round 10, D1: the two notices of automatic renewal. Their values are read at send time
   * from the `service_auto_renew_runs` row the notification names (ADR 0030 \u00a71).
   */
  {
    key: 'bot.service.auto_renew_funds_short',
    description:
      'Round 10, D1: sent at most once per service per period when automatic renewal found the ' +
      'wallet short of the renewal total. Nothing was charged and no order was left waiting; ' +
      'the service is renewed automatically if the wallet is topped up before the deadline. ' +
      'Superseded unsent if the period was renewed meanwhile, automatic renewal was switched ' +
      'off, or the wallet now covers it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: true,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'The renewal total quoted when the run was made.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The deadline the renewal was for.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * NEXA-OWNER-BATCH-1 PR-3: the one warning before an automatic deletion. Its values are read
   * at send time from the `service_auto_delete_runs` row the notification names (ADR 0030 §1).
   */
  {
    key: 'bot.service.auto_delete_warning',
    description:
      'NEXA-OWNER-BATCH-1 PR-3: sent at most once per service per due cycle, ' +
      'service.auto_delete.warn_hours before an EXPIRED or SUSPENDED service may be deleted ' +
      'automatically. Carries the renew button of the existing renewal flow. Superseded unsent ' +
      'if the service was renewed or resumed meanwhile, was terminated, or the feature was ' +
      'switched off.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: true,
      },
      {
        token: 'deleteAt',
        type: 'DATETIME',
        description: 'The earliest moment the service may be deleted.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.auto_renew_price_changed',
    description:
      'Round 10, D1: sent once when automatic renewal did not renew a service because its ' +
      'renewal now costs more than the total the customer agreed to when switching it on. ' +
      'Nothing was charged; the customer may renew by hand and switch automatic renewal on ' +
      'again at the new price.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: true,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'The renewal total quoted now.',
        required: true,
        repeatable: false,
      },
      {
        token: 'consented',
        type: 'MONEY',
        description: 'The renewal total the customer agreed to when switching it on.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * WP-A9: the wallet low-balance alert and the two pending-payment reminders. Their values
   * are read at send time from the subject (a reader, not a payload \u2014 ADR 0030 \u00a71).
   */
  {
    key: 'bot.wallet.low_balance',
    description:
      'Sent once when a customer\u2019s wallet balance falls below the tenant\u2019s ' +
      'wallet.low_balance.threshold, and again only after it has recovered to the ' +
      'threshold and fallen once more. Off until an operator turns on ' +
      'wallet_low_balance_reminders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The wallet balance when the message is sent, derived from the ledger.',
        required: false,
        repeatable: true,
      },
      {
        token: 'threshold',
        type: 'MONEY',
        description: 'The threshold the balance fell below.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.digital.subscription_ending',
    description:
      'Sent once for each reminder step before a timed digital product ends. Re-checked at send time.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'days',
        type: 'NUMBER',
        description: 'Whole days left, rounded up.',
        required: true,
        repeatable: false,
      },
      {
        token: 'until',
        type: 'DATE',
        description: 'When it ends.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.digital.subscription_ended',
    description:
      'Sent once when a timed digital product ends, while digital_subscription_ended_notice is on.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.pending_reminder',
    description:
      'Sent once, reminders.payment_pending_minutes before a card-to-card payment\u2019s ' +
      'deadline, while the customer has neither sent a receipt nor said they paid. Never ' +
      'sent for a payment that is settled, cancelled or expired \u2014 re-checked at send time.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'The invoice reference the customer was given with the instructions.',
        required: false,
        repeatable: true,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'Whole minutes left before the deadline, at send time; at least one.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The payment\u2019s deadline.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.recovery.selection',
    description:
      'Marketing. Sent once for a plan the customer chose and did not confirm, while it is still sold.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.recovery.checkout',
    description: 'Marketing. Sent once for an order that is still waiting to be paid.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The order total, as quoted.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.recovery.expired',
    description:
      'Marketing. Sent once for an unpaid order that expired, while its plan is still sold.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.recovery.inactive',
    description:
      'Marketing. Sent once to a customer who has not bought anything since their last paid order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.digital_recovery.selection',
    description:
      'Digital shop marketing. Sent once for a plan the customer chose and did not confirm, while it is still sold.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.digital_recovery.checkout',
    description: 'Digital shop marketing. Sent once for an order that is still waiting to be paid.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.digital_recovery.expired',
    description:
      'Digital shop marketing. Sent once for an unpaid order that expired, while its plan is still sold.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'What the order was for, as it was named when it was made.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.digital_recovery.inactive',
    description:
      'Digital shop marketing. Sent once to a customer who has not bought anything since their last paid order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.pending_reminder',
    description:
      'Sent once, reminders.payment_pending_minutes before an unpaid order\u2019s own ' +
      'deadline, when no payment for it is under way. Never sent for an order that is ' +
      'paid, cancelled or expired \u2014 re-checked at send time.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'total',
        type: 'MONEY',
        description: 'The order\u2019s total, as quoted.',
        required: false,
        repeatable: true,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'Whole minutes left before the deadline, at send time; at least one.',
        required: false,
        repeatable: true,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The order\u2019s deadline.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.provision_delayed',
    description:
      'Shown when provisioning could not be completed and an operator has been told. ' +
      'Deliberately does NOT invite the customer to try again: a retry after an ' +
      'unknown outcome is how a duplicate account is created.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * B8: both directions of the switch ASK before acting. The first tap (`u:` / `e:`) edits the
   * card into one of these questions and plans nothing; only the confirm button (`uq:` /
   * `eq:`) plans the operation, and the cancel button redraws the card.
   */
  {
    key: 'bot.service.suspend_confirm',
    description:
      'B8: the question a customer is asked before their service is switched OFF, drawn in ' +
      'place of the service card. Nothing is changed on the server until they confirm.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service\u2019s account name on the panel, as the card shows it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.resume_confirm',
    description:
      'B8: the question a customer is asked before their service is switched back ON, drawn ' +
      'in place of the service card. Nothing is changed on the server until they confirm.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service\u2019s account name on the panel, as the card shows it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.suspend_confirm_button',
    description: 'B8: the button on the switch-off question that performs it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.resume_confirm_button',
    description: 'B8: the button on the switch-on question that performs it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.toggle_cancel_button',
    description:
      'B8: the button on either switch question that changes nothing and puts the service ' +
      'card back.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.suspend_button',
    description:
      'The button that asks for a service to be paused. Drawn only when the service ' +
      'is ACTIVE and the panel behind it declares DISABLE_USER \u2014 but not drawing ' +
      'it is never the control: `requestFromCustomer` checks ownership, the legal ' +
      'from-state and the panel capability again, so a tap on a stale message is ' +
      'refused rather than performed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.resume_button',
    description:
      'The button that asks for a paused service to start serving again. Drawn only ' +
      'when the service is SUSPENDED and the panel declares ENABLE_USER.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.terminate_button',
    description:
      'The button that BEGINS ending a service. It does not end one: it asks for the ' +
      'confirmation below. Its own key rather than a reuse of the confirm label ' +
      'because the two must not read alike \u2014 one opens a question and the other ' +
      'answers it, and a customer who cannot tell them apart will end a service by ' +
      'tapping twice in the same place.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.terminate_confirm',
    description:
      'The confirmation question, naming the service about to be ended and saying ' +
      'plainly that it cannot be undone. The only screen between a customer and the ' +
      'deletion of their provider account, so it states the consequence rather than ' +
      'asking "are you sure": the research records the legacy system destroying six ' +
      'order classes on one unconfirmed press.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description:
          'What the customer bought, from the order\u2019s frozen snapshot \u2014 ' +
          'never the service id, which is not a name a customer can recognise.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.renew_button',
    description:
      'The button that opens a renewal quote. It buys nothing: it shows the price and ' +
      'asks. Drawn only when the service is ACTIVE or EXPIRED, its product is still ' +
      'purchasable, and the panel declares RENEW_USER — and not drawing it is ' +
      'never the control, because every one of those is re-checked when the tap ' +
      'arrives and again when the money moves.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.add_traffic_button',
    description:
      'The button that lists the extra-traffic packages on offer. Drawn only when the ' +
      'service is ACTIVE, the panel declares ADD_VOLUME, and at least one package is ' +
      'configured and priced — an action with no configured price is explicitly ' +
      'unavailable rather than free.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.add_time_button',
    description:
      'The button that lists the extra-time packages on offer. Drawn under the same ' +
      'three conditions as extra traffic, against ADD_TIME.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * WP-A5 — extra users / devices. Four keys: the button, the choice screen, one
   * quantity button, and the pre-invoice block that states what the order bought.
   */
  {
    key: 'bot.service.add_devices_button',
    description:
      'The button that opens the extra users / devices offer for a service. Drawn only ' +
      'when the service is ACTIVE, its device limit is recorded, the panel’s adapter ' +
      'declares DEVICE_LIMIT_ADJUSTMENT and implements it, and a priced extra-users ' +
      'add-on applies to this service with room left under its maximum. Not drawing it ' +
      'is never the control: every condition is re-checked on the tap, at confirmation ' +
      'and when the money moves.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.devices_choice',
    description:
      'The extra users / devices screen: how many the service allows now, the price of ' +
      'one more, and how many more can still be bought. The quantities are on the ' +
      'BUTTONS below it, each bounded by the server from the configured maximum.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'currentLimit',
        type: 'NUMBER',
        description: 'The device limit the service holds now, from its own record.',
        required: true,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of ONE extra user / device, with its currency.',
        required: true,
        repeatable: false,
      },
      {
        token: 'remaining',
        type: 'NUMBER',
        description: 'How many more may still be bought for this service.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.devices_option',
    description:
      'One quantity button on the extra users / devices screen: how many, and the list ' +
      'price of that many. The quote screen the customer answers is where the final ' +
      'figure — after any discount — is stated.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'quantity',
        type: 'NUMBER',
        description: 'How many extra users / devices this button buys.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'The list price of that many, with its currency.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * WP-A6 — service location change. The button, the choice screen and its two target
   * buttons, the free change's confirmation and its button, the answer to a free
   * request, and three refusals. A paid change is answered by the ordinary pre-invoice,
   * with `bot.order.preinvoice_location_change` as its block.
   */
  {
    key: 'bot.service.change_location_button',
    description:
      'The button that opens the location change for a service. Drawn only when the ' +
      'service is ACTIVE, the panel’s adapter declares LOCATION_CHANGE and implements it, ' +
      'the service’s current location is known, and at least one enabled, priced target ' +
      'other than it is configured for this service. Not drawing it is never the control: ' +
      'every condition is re-checked on the tap, at confirmation and when the money moves.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.location_remaining',
    description:
      'R11 B4: the line that tells a customer how many location changes this service still ' +
      'has, «تغییر لوکیشن باقی‌مانده: ۲ از ۳». Rendered into `locationRemaining` of the service ' +
      'card and of the location change screen, and ONLY where location change is enabled for ' +
      'the service AND a limit (changes per period) is set; with no limit, or with the ' +
      'feature off, it is never rendered. Both figures come from the same window the server ' +
      'enforces (`locationChangeWindow`), so the remaining number is what a request will be ' +
      'allowed — 0 included, which the refusal then agrees with. A read; no money.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'NUMBER',
        description:
          'Location changes this service may still make in the current period; 0 or more.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The most location changes the period allows (the configured limit).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.location_choice',
    description:
      'The location change screen: where the service is now. The targets are on the ' +
      'BUTTONS below it, each one a location the operator configured for this service, ' +
      'with its price or «free».',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'currentLocation',
        type: 'STRING',
        description: 'The name of the location the service is in now, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'locationRemaining',
        type: 'STRING',
        description:
          'Rendered `bot.service.location_remaining`, only when a limit is set (R11 B4).',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.location_option',
    description:
      'One target button on the location change screen: the location’s name and the list ' +
      'price of moving there. The pre-invoice the tap produces states the final figure, ' +
      'after any discount.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'location',
        type: 'STRING',
        description: 'The target location’s name, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'The list price of the move, with its currency.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.location_option_free',
    description:
      'One target button on the location change screen for a move the operator made free ' +
      '(a configured price of zero — never an unconfigured one).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'location',
        type: 'STRING',
        description: 'The target location’s name, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.location_confirm_free',
    description:
      'The confirmation a FREE location change asks for: from where, to where, that it ' +
      'costs nothing, and that the connection details may change — never a promise that ' +
      'the link survives, because no panel in this release guarantees it. Nothing is ' +
      'changed until the customer confirms.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'fromLocation',
        type: 'STRING',
        description: 'The location the service is in now.',
        required: true,
        repeatable: false,
      },
      {
        token: 'toLocation',
        type: 'STRING',
        description: 'The location it would be moved to.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.location_confirm_button',
    description: 'The button that confirms a free location change.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.location_requested',
    description:
      'The answer to a confirmed free location change: it was recorded and will be carried ' +
      'out on the panel, and the customer will be told the outcome — through the ' +
      'notification lane, as for every service action. New connection details, if the ' +
      'move produced any, are sent the same way a new link always is.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.location_same',
    description:
      'A location change refused because the chosen target is where the service already ' +
      'is. Nothing was changed or charged.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.location_cooldown',
    description:
      'A location change refused because the service was moved too recently: the ' +
      'operator configured a wait between two changes. Nothing was changed or charged.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.location_limit',
    description:
      'A location change refused because the service already had as many changes as the ' +
      'operator allows in the rolling period. Nothing was changed or charged.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_unavailable',
    description:
      'Shown when an action a customer asked for cannot be sold right now — no ' +
      'package is configured, the plan behind a renewal has been withdrawn, or the ' +
      'panel cannot perform it. One message for all three because the customer’s ' +
      'next step is the same and naming which would tell them about an operator’s ' +
      'configuration; the operational log carries the distinction an operator needs.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_not_allowed',
    description:
      'Shown when the SERVICE is not in a state this action means anything from — ' +
      'a terminated service cannot be renewed, a suspended one cannot be topped up. ' +
      'Distinct from the message above because the remedy is the customer’s ' +
      'rather than the operator’s.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_in_progress',
    description:
      'The one TRANSIENT commercial refusal: this service already has a renewal or a ' +
      'top-up the panel has not applied yet, so the next purchase waits. Its own key ' +
      'because the customer\u2019s next step is to try again in a moment, and every other ' +
      'refusal in this group means a thing that will not become possible by waiting. ' +
      'A shared sentence would send somebody whose renewal is seconds away to support.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.addon_choice',
    description:
      'The heading above the configured packages a customer may buy. The amounts and ' +
      'prices are on the BUTTONS, each of which carries a package id and nothing else ' +
      '— a callback is an intent and an identifier, never a quantity or a price.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.addon_custom_button',
    description:
      'W01: the button that asks for an amount of traffic or time of the customer’s own.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.addon_both_button',
    description: 'W02: the button that buys traffic and time for one service together.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.addon_ask_traffic',
    description:
      'W01: asks how many GB to add. The next message is read as the amount, for ten minutes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'min',
        type: 'NUMBER',
        description: 'The smallest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The largest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'step',
        type: 'NUMBER',
        description: 'Always 1. Kept for a text written before the increment was fixed.',
        required: false,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of one GB or one day.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_ask_time',
    description: 'W01, W02: asks how many days to add, after the traffic when both are bought.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'trafficBytes',
        type: 'BYTES',
        description: 'The traffic already chosen, when both are bought.',
        required: false,
        repeatable: false,
      },
      {
        token: 'min',
        type: 'NUMBER',
        description: 'The smallest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The largest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'step',
        type: 'NUMBER',
        description: 'Always 1. Kept for a text written before the increment was fixed.',
        required: false,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of one GB or one day.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_invalid_traffic',
    description:
      'W01: the amount of traffic typed is not one that may be chosen. It is asked for again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'min',
        type: 'NUMBER',
        description: 'The smallest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The largest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'step',
        type: 'NUMBER',
        description: 'Always 1. Kept for a text written before the increment was fixed.',
        required: false,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of one GB or one day.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_invalid_time',
    description:
      'W01: the number of days typed is not one that may be chosen. It is asked for again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'min',
        type: 'NUMBER',
        description: 'The smallest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The largest amount this service is sold at once.',
        required: true,
        repeatable: false,
      },
      {
        token: 'step',
        type: 'NUMBER',
        description: 'Always 1. Kept for a text written before the increment was fixed.',
        required: false,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of one GB or one day.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_option',
    description:
      'One package button: what it is called and what it costs. The AMOUNT is not here ' +
      'and is on `bot.service.action_quote`, the screen the customer answers — exactly ' +
      'where a product catalogue puts it, because a Telegram button label is one line ' +
      'and the figure that matters is the one beside the confirm button. Rendered from ' +
      'the row the operator configured, so a price a customer sees is the price the ' +
      'server will charge.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The package’s own name, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description:
          'What it costs, with its currency. A MONEY placeholder rather than a number, ' +
          'for the reason the whole catalogue uses one: the legacy system rendered the ' +
          'same figure as تومان on one template and ' +
          'ریال on its twin, a factor of ten apart.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.action_quote',
    description:
      'The offer a customer answers: what this action buys for this service, and what ' +
      'it costs. The number here is the number the order was written with — the ' +
      'quote is taken when the draft is made and never re-taken, so a customer is ' +
      'never charged a price they did not see.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'productTitle',
        type: 'STRING',
        description:
          'What is being bought — the plan’s title for a renewal, the ' +
          'package’s for a quantity purchase.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'What it costs, with its currency.',
        required: true,
        repeatable: false,
      },
      /*
       * WHAT the customer is buying, beside what it costs.
       *
       * Optional because a renewal of an unlimited-in-one-direction plan has nothing to
       * say in that field, and zero here means "this purchase buys none of this" rather
       * than the UNLIMITED that the same zero means on a PRODUCT. The renderer owns that
       * distinction, which is why both are typed rather than pre-formatted numbers.
       *
       * They are here because a title is free text an operator wrote. «بسته ویژه» encodes
       * no allowance at all, and a screen that showed only that and a price let a
       * customer reach the payment buttons without ever being told how many bytes or
       * days they were buying. The frozen order line already carries both figures; not
       * rendering them was the omission.
       */
      {
        token: 'trafficBytes',
        type: 'BYTES',
        description:
          'Traffic this purchase adds, or 0 when it adds none. The renderer owns the ' +
          'unit, exactly as on `bot.order.summary`.',
        required: false,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Days this purchase adds, or 0 when it adds none.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.action_confirm_button',
    description:
      'The button that commits the customer to the quote above and moves the order to ' +
      'awaiting payment. Its own key rather than a reuse of the purchase confirmation, ' +
      'because the two answer different questions and a shared label is a label that ' +
      'cannot say which.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.terminate_confirm_button',
    description:
      'The button that actually ends the service. The ONLY callback that plans a ' +
      'TERMINATE; every other path through this surface stops at the question above.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_requested',
    description:
      'Acknowledges that a pause, resume or end was recorded and is being applied to ' +
      'the panel. Deliberately does NOT say it is done: the provider call happens in ' +
      'the provisioner, seconds later, and can fail. Claiming completion here would ' +
      'be the fabricated success this codebase refuses \u2014 the same reason ' +
      '`bot.service.provisioning` says a service is being made rather than made.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_succeeded',
    description:
      'Tells a customer the pause, resume, end, renewal or allowance they asked for ' +
      'reached the panel. The counterpart to `bot.service.action_requested`, which ' +
      'deliberately claims only that the request was recorded \u2014 this is the ' +
      'message that says it actually happened, and without it the customer is never ' +
      'told, which for a renewal they have paid for is the gap this key closes.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.action_failed',
    description:
      'Tells a customer the action they asked for will not happen, so they can ask ' +
      'again or contact support rather than waiting for something that has stopped ' +
      'coming. Says nothing about WHY: a provider failure reason is operational detail ' +
      'and belongs in the operations log, not in a customer message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R2 (v0.3.5 real-test item 11): a successful RENEWAL is its own result message, never
   * the generic "your request was applied". Sent by the notification lane as
   * `SERVICE_RENEWED`; every value is read at send time from the operation the row names.
   */
  {
    key: 'bot.service.renewed',
    description:
      'R2: the dedicated result of a successful renewal, sent as a NEW message by the ' +
      'customer notification lane (SERVICE_RENEWED) after the payment message was closed. ' +
      'Its values are read at send time from the renewal operation, its order and the ' +
      'service; its one button opens the renewed service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'username',
        type: 'STRING',
        description: 'The renewed account name on the panel, as the service card shows it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'How long the renewal bought, from the order that paid for it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'renewedTraffic',
        type: 'TRAFFIC_LIMIT',
        description: 'Traffic purchased by this renewal. Zero represents an unlimited purchase.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The new expiry the renewal left the service at. Absent when it has none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The tracking code of the payment that paid for the renewal. Absent when none was recorded.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * R5C-1 item 4: the receipt of a paid extra-traffic or extra-time package. Sent by the
   * notification lane as `SERVICE_TRAFFIC_ADDED` / `SERVICE_TIME_ADDED`, which EDITS the
   * order's payment message into it; every value is read at send time from the operation the
   * row names \u2014 a reader, not a payload (ADR 0030 \u00a71). `bot.service.addon_paid` is the
   * sentence that message carries until the receipt replaces it.
   */
  {
    key: 'bot.service.addon_traffic_added',
    description:
      'R5C-1: the receipt of a successful extra-traffic purchase, sent by the customer notification lane (SERVICE_TRAFFIC_ADDED) onto the order\u2019s payment message when it can be edited, else as a new message. Values are read at send time from the ADD_TRAFFIC operation, its order, the wallet debit or payment that paid for it, and the service; its one button opens the service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The title of the package that was bought, as the operator named it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'traffic',
        type: 'BYTES',
        description: 'The traffic the package added, from the order’s frozen line.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'What the customer paid for the package, from the order that bought it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balanceBefore',
        type: 'MONEY',
        description:
          'The wallet balance just before the purchase debit. Present only for a wallet payment; its line is dropped otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'balanceAfter',
        type: 'MONEY',
        description:
          'The wallet balance right after the purchase debit. Present only for a wallet payment.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The 8-character tracking code of the payment, for a payment that did not come from the wallet. Absent otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: 'The account name on the panel, as the service card shows it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'totalTraffic',
        type: 'TRAFFIC_LIMIT',
        description:
          'The service’s new total traffic allowance, from the operation’s own frozen target.',
        required: false,
        repeatable: false,
      },
      {
        token: 'orderCode',
        type: 'STRING',
        description: 'The 8-character tracking code of the order.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_time_added',
    description:
      'R5C-1: the receipt of a successful extra-time purchase, sent by the customer notification lane (SERVICE_TIME_ADDED) onto the order\u2019s payment message when it can be edited, else as a new message. Values are read at send time from the ADD_TIME operation, its order, the wallet debit or payment that paid for it, and the service; its one button opens the service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The title of the package that was bought, as the operator named it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The days the package added, from the order’s frozen line.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'What the customer paid for the package, from the order that bought it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balanceBefore',
        type: 'MONEY',
        description:
          'The wallet balance just before the purchase debit. Present only for a wallet payment; its line is dropped otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'balanceAfter',
        type: 'MONEY',
        description:
          'The wallet balance right after the purchase debit. Present only for a wallet payment.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The 8-character tracking code of the payment, for a payment that did not come from the wallet. Absent otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: 'The account name on the panel, as the service card shows it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The service’s new expiry, from the operation’s own frozen target.',
        required: false,
        repeatable: false,
      },
      {
        token: 'orderCode',
        type: 'STRING',
        description: 'The 8-character tracking code of the order.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.addon_paid',
    description:
      'R5C-1: what the order\u2019s payment message says once an extra-traffic or extra-time ' +
      'package is paid from the wallet and until it reaches the panel \u2014 the same message is ' +
      'then edited into the receipt (`bot.service.addon_traffic_added` / ' +
      '`bot.service.addon_time_added`). It claims only that the package is being applied.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Round N, package D: the reseller monthly minimum (`docs/round-n-reseller-audit.md` §3.4).
   * Sent by the customer notification lane only; values read at send time from the
   * `reseller_minimum_notices` row the notification names and the month's sales.
   */
  {
    key: 'bot.reseller.savings_short',
    description: 'Compact effective discount after the payable price on plan buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'percent',
        type: 'STRING',
        description: 'Percentage saved.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.reseller.savings_breakdown',
    description: 'The exact savings against the published price of a reseller offer.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'listPrice',
        type: 'MONEY',
        description: 'Published price.',
        required: true,
        repeatable: false,
      },
      {
        token: 'resellerPrice',
        type: 'MONEY',
        description: 'Reseller offer price.',
        required: true,
        repeatable: false,
      },
      {
        token: 'saved',
        type: 'MONEY',
        description: 'Difference between the two prices.',
        required: true,
        repeatable: false,
      },
      {
        token: 'percent',
        type: 'STRING',
        description: 'Percentage saved.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.reseller.minimum_reminder',
    description:
      'Sent once a month to an active reseller whose sales this month are still below their ' +
      'monthly minimum, reminders.reseller_minimum_days local days before the month ends. ' +
      'Behind reseller_minimum_reminders. Informational: nothing happens to a reseller below ' +
      'the minimum.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minimum',
        type: 'MONEY',
        description:
          'The reseller\u2019s monthly minimum, as recorded when the reminder was raised.',
        required: false,
        repeatable: true,
      },
      {
        token: 'achievedSales',
        type: 'MONEY',
        description: 'The reseller\u2019s sales this month when the message is sent.',
        required: false,
        repeatable: true,
      },
      {
        token: 'remainingSales',
        type: 'MONEY',
        description: 'How much is still needed to reach the minimum when the message is sent.',
        required: false,
        repeatable: true,
      },
      {
        token: 'days',
        type: 'NUMBER',
        description: 'How many days of the month are left, today included.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.reseller.expired',
    description:
      'Round 11, C2: sent once, through the customer notification lane, when a reseller\u2019s ' +
      'expiry date has passed and the expiry sweep suspended the reseller. Prices are the ' +
      'normal ones again; nothing was charged, credited or refunded. An administrator who ' +
      'extends the expiry date in the Web Admin re-activates the reseller.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.reseller.minimum_achieved',
    description:
      'Sent once a month to an active reseller whose sales this month reached their monthly ' +
      'minimum. Behind reseller_minimum_achieved_notices, off by default.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minimum',
        type: 'MONEY',
        description: 'The reseller\u2019s monthly minimum.',
        required: false,
        repeatable: true,
      },
      {
        token: 'achievedSales',
        type: 'MONEY',
        description: 'The reseller\u2019s sales this month when the minimum was reached.',
        required: false,
        repeatable: true,
      },
    ],
  },
  {
    key: 'bot.service.renewed_details_button',
    description:
      'R2: the one button on the renewal result. Opens the renewed service card directly, ' +
      'through the ordinary ownership check of whoever taps it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.renew_paid',
    description:
      'R2: what the renewal payment message becomes once a wallet payment settled it: the ' +
      'wizard is closed with no buttons, and the renewal result follows as its own message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.capability_unsupported',
    description:
      'Shown when the customer asks for something the panel behind their service ' +
      'cannot do. Names the limitation instead of failing quietly.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.applied',
    description: 'Confirms a discount code and the amount it took off.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The code, normalised to upper case.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'MONEY',
        description: 'How much was taken off.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.discount.limit',
    description: 'Customer usage limit reached.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.total',
    description: 'Total usage limit reached.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.expired',
    description: 'Discount expired.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.inactive',
    description: 'Campaign inactive.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.minimum',
    description: 'Minimum subtotal required.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.ineligible',
    description: 'Customer ineligible.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.product',
    description: 'Product or category outside scope.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.purpose',
    description: 'Order purpose outside scope.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.rejected',
    description: 'Fallback when a discount was not previously used or assigned to this customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.enter_button',
    description:
      'The button on a new-purchase summary that opens the discount-code window (WP8 ' +
      'P11). A label, not a claim that any code will apply.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.remove_button',
    description: 'The button that takes an entered code off a draft and re-quotes it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.ask',
    description:
      'Asks for the code once the window is open. It names the window, so a customer ' +
      'knows their next message is read as a code — the one thing that keeps an ' +
      'ordinary message from being swallowed by a prompt they did not know was waiting.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.discount.no_longer_valid',
    description:
      'Shown at confirmation when a discount the summary included no longer holds. ' +
      'Nothing was charged and the order was not re-priced; the customer starts again ' +
      'and sees the quote as it now stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.invite',
    description:
      "The customer's own referral link and code, for sharing, and how many people have " +
      'joined through it (WP9 F12). Whoever opens the link as a NEW customer is attributed ' +
      'to this one for good; the text promises no amount, because the rate belongs to the ' +
      'orders the referred customer has not placed yet. Never rendered before WP9, so the ' +
      'two tokens it gained change no message a customer has seen.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'referralCode',
        type: 'STRING',
        description: "The customer's derived referral code.",
        required: true,
        repeatable: false,
      },
      {
        token: 'referralLink',
        type: 'STRING',
        description: 'The t.me deep link that carries the code to /start.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredCount',
        type: 'NUMBER',
        description: 'How many customers have been attributed to this one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.unconfigured',
    description:
      'Shown when a tenant has not configured a referral reward. The feature is ' +
      'disabled rather than paying zero.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.button',
    description:
      'RETIRED (F5): the wallet screen\u2019s referral button. The wallet shows wallet ' +
      'operations only; the referral program is reached from its own main-menu button ' +
      '(`bot.menu.referral`) and /referral. Nothing renders it; it stays declared so a ' +
      'stored override keeps parsing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.trial.unavailable',
    description:
      'Shown when a trial cannot be issued — no panel offers one right now, the ' +
      'customer\u2019s limit is reached, or the chosen panel can no longer take one. One ' +
      'message, for the reason the discount rejection gives.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.trial.issued',
    description:
      'Confirms that a trial service is being created. Says nothing about the link: it ' +
      'arrives on its own, through the same delivery a purchase uses, once the panel has ' +
      'answered.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.trial.button',
    description:
      'RETIRED (F5): the catalogue\u2019s trial button. A trial is not something a customer ' +
      'browses to: it is taken from its own main-menu button (`bot.menu.trial`) and ' +
      '/trial, and the purchase flow no longer draws it. Nothing renders it; it stays ' +
      'declared so a stored override keeps parsing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R1: the choice of panel, when more than one offers a trial. Only panels whose trial is
   * enabled and configured AND which the one eligibility evaluator lets take a new account
   * are listed; with exactly one the trial is taken directly and this is never shown.
   */
  {
    key: 'bot.trial.choose_panel',
    description:
      'Asks the customer which server to take their free trial on, above one button per ' +
      'panel that offers one right now. Shown only when more than one does.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.trial.panel_button',
    description:
      'One panel on the trial choice: its trial name, the traffic and the hours it gives.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'label',
        type: 'STRING',
        description: 'The trial’s name as the operator set it, else the panel’s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'traffic',
        type: 'BYTES',
        description: 'The trial’s traffic allowance.',
        required: false,
        repeatable: false,
      },
      {
        token: 'hours',
        type: 'NUMBER',
        description: 'How many hours the trial lasts.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_service.button',
    description:
      'The catalogue button that starts a custom service (Package D). Drawn only while the ' +
      'custom_service flag is on and at least one location can price this customer, and ' +
      'decided again on the server when tapped.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.back_button',
    description:
      'R12 F3: «بازگشت به مکان‌ها» under the custom-service volume and days questions. There is no pre-invoice yet at that point, so it re-opens the location list and closes the open text window.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.locations',
    description:
      'Asks the customer to choose a location for a custom service. The buttons below are ' +
      'the location labels the operator wrote.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.ask_volume',
    description:
      'Asks for the volume of a custom service, in GB, with at most two decimals. The next ' +
      'plain message is read as the figure, for ten minutes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'location',
        type: 'STRING',
        description: 'The location chosen.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minGb',
        type: 'STRING',
        description: 'The smallest volume the configured rules price here, in GB.',
        required: true,
        repeatable: false,
      },
      {
        token: 'maxGb',
        type: 'STRING',
        description: 'The largest volume the configured rules price here, in GB.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_service.invalid_volume',
    description:
      'The typed volume is not a positive GB figure with at most two decimals. The window ' +
      'stays open, so the customer simply sends it again. Names the volume as the wrong input ' +
      'and repeats the allowed range.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minGb',
        type: 'STRING',
        description: 'The smallest volume the configured rules price here, in GB.',
        required: true,
        repeatable: false,
      },
      {
        token: 'maxGb',
        type: 'STRING',
        description: 'The largest volume the configured rules price here, in GB.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_service.ask_days',
    description:
      'Asks for the days of a custom service, a whole positive number, after the volume was ' +
      'read. The next plain message is read as the figure, for ten minutes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'volumeBytes',
        type: 'BYTES',
        description: 'The volume just read.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minDays',
        type: 'STRING',
        description: 'The fewest days the configured rules price here.',
        required: true,
        repeatable: false,
      },
      {
        token: 'maxDays',
        type: 'STRING',
        description: 'The most days the configured rules price here.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_service.invalid_days',
    description:
      'The typed day count is not a whole positive number within the allowed range. The window ' +
      'stays open. Names the days as the wrong input and repeats the range.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minDays',
        type: 'STRING',
        description: 'The fewest days the configured rules price here.',
        required: true,
        repeatable: false,
      },
      {
        token: 'maxDays',
        type: 'STRING',
        description: 'The most days the configured rules price here.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_service.volume_unpriced',
    description:
      'The typed volume is inside the allowed range but no price rule covers it for this ' +
      'customer on this location (a gap between rules). Names the volume as the part that ' +
      'cannot be priced; the window stays open.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.days_unpriced',
    description:
      'The typed days are inside the allowed range but no price rule covers them for this ' +
      'customer on this location (a gap between rules). Names the duration as the part that ' +
      'cannot be priced; the window stays open.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.unavailable',
    description:
      'A custom service cannot be sold for this request: the feature is off, the location is ' +
      'no longer offered, its panel cannot take a new service, or no price rule covers this ' +
      'volume or these days for this customer. ONE sentence for every reason, like ' +
      '`bot.order.unavailable`: the audit row names which, and the customer can act on none ' +
      'of them beyond trying other figures.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.not_extendable',
    description:
      'A renewal, extra traffic or extra time was asked for on a custom service, which has no ' +
      'product to renew from (`OQ-PKG-D-01`). Suggests buying a new custom service instead.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_service.terms_changed',
    description:
      'Shown at confirmation when a price rule behind this custom-service quote changed, was ' +
      'disabled or deleted, or the location stopped being offered, since the summary. Nothing ' +
      'was charged and the order was not re-priced; the customer starts again and sees the ' +
      'price as it now stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.trial.not_delivered',
    description:
      'A trial could not be created on its panel. Says the trial was given back, so it ' +
      'does not count against the customer. Deliberately says nothing about money, ' +
      'because none moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.refund.completed',
    description:
      'Tells a customer an operator\u2019s refund is complete: the money is back on their ' +
      'wallet, or has been sent back to them out of band. Sent once per COMPLETED refund, ' +
      'including each part of a partial refund, and never for a refund still awaiting an ' +
      'external transfer, which is a promise rather than a fact. Carries no amount and no ' +
      'channel: the lane has no payload (ADR 0030 \u00a71), so the sentence is true of both ' +
      'channels and points at /wallet. The automatic refund of an undeliverable order is ' +
      'told by `bot.order.refunded_to_wallet` instead (docs/wp10-payments-audit.md P3).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * ---------------------------------------------------------------------------
   * Customer UX completion (docs/customer-ux-completion-audit.md).
   *
   * The bodies in the catalogue are the owner's approved defaults, verbatim. Every
   * screen is composed from ONE main key plus per-line keys, so an absent optional
   * block is omitted rather than rendered as a label with nothing after it, and an
   * operator can still edit each piece from Content. A DECLARED optional placeholder
   * with no value takes its line with it (`renderTemplateBody`); that rule is what
   * lets these bodies hold the approved lines as written.
   * ---------------------------------------------------------------------------
   */
  {
    key: 'bot.service.delivered',
    description:
      'The delivery card after a successful purchase: sent as the caption of the QR ' +
      'code encoded from the EXACT subscription URL in the body. TELEGRAM_HTML so the ' +
      'link is in <code> and copies on tap. The location line is optional: it is the ' +
      'product’s service-location label, and a product with none shows no line rather ' +
      'than an empty one. Never split across messages — when the caption is too long ' +
      'for Telegram the whole card goes as one text message after the picture.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service’s username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description: 'The product’s public name, frozen on the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceLocation',
        type: 'STRING',
        description: 'The product’s service-location label, when configured.',
        required: false,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The plan’s validity in days; 0 is unlimited.',
        required: true,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The plan’s traffic allowance; 0 is unlimited.',
        required: true,
        repeatable: false,
      },
      {
        token: 'subscriptionUrl',
        type: 'STRING',
        description:
          'The subscription URL issued by the provider — the same string the QR encodes.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.delivered_qr_caption',
    description:
      'The short caption under the QR picture when the full card does not fit a Telegram ' +
      'caption and follows as its own message. Carries no link: the link is in the card.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.link_qr_caption',
    description:
      'The caption of the QR picture sent under the link view, after «🔗 لینک اشتراک» on the ' +
      'service card: the QR of the link in the message above. Carries no link and claims no ' +
      'message follows.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.delivery_tutorial',
    description:
      'Phase 2 item 5: the tutorial a panel sends automatically, once, after a service on it ' +
      'is delivered (a purchase, a trial, or both, as the operator chose) — as its own ' +
      'message, or as the caption of the tutorial video when it fits whole. The wrapper of ' +
      'operator-authored content, like `bot.faq.page`: the text is the panel tutorial as the ' +
      'operator wrote it, drawn by the client-app guide renderer, and `{icon:slot}` markers in ' +
      'it become premium emoji on an eligible bot.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'text',
        type: 'STRING',
        description: 'The panel tutorial, whole.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.tutorial_button',
    description: 'Opens the connection guide’s platform choice.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.connected_button',
    description: 'The customer says they connected. Acknowledged; nothing is written.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.problem_button',
    description: 'The customer has a problem: opens the FAQ and support screen.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.connected_ack',
    description: 'The answer to “I connected”. Changes nothing, so it claims nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.choose',
    description: 'The connection guide’s first screen: pick the platform.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.android_button',
    description: 'Platform button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.ios_button',
    description: 'Platform button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.windows_button',
    description: 'Platform button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.macos_button',
    description: 'Platform button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.linux_button',
    description: 'Platform button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.android',
    description:
      'The connection guide for Android, shown when no enabled client app is configured for the platform (WP-A10). A raw template the operator rewrites for their own apps and links; the default is deliberately short and names nothing this installation does not offer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.ios',
    description: 'The connection guide for iOS. See `bot.tutorial.android`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.windows',
    description: 'The connection guide for Windows. See `bot.tutorial.android`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.macos',
    description: 'The connection guide for macOS. See `bot.tutorial.android`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.linux',
    description: 'The connection guide for Linux. See `bot.tutorial.android`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- WP-A10: app downloads and connection guides -------------------------------------
  {
    key: 'bot.command.apps',
    description: 'The one-line description Telegram shows beside /apps in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.apps',
    description:
      'The main-menu button for app downloads and connection guides. A ROUTE as well as a label: the shared catalogue text is what a tap is matched against.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.tutorial.other_button',
    description:
      'Platform button for apps filed under "Other". Drawn only while at least one enabled entry the customer may see is filed there.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.platform',
    description:
      'Heading over one platform’s recommended apps. The apps are the buttons below it, one per enabled entry the customer may see, in the operator’s order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.platform_empty',
    description:
      'A platform with no guide of its own ("Other") and no app the customer may see — a stale button, or every entry since disabled.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.detail',
    description:
      'One app: its name and connection guide, rendered as plain text. The download links are the buttons below it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'description',
        type: 'STRING',
        description:
          'Retired: an app no longer has a short description, so this is never filled. Kept declared so a saved text that still names it renders nothing for it instead of a literal token.',
        required: false,
        repeatable: false,
      },
      {
        token: 'guide',
        type: 'STRING',
        description:
          'The operator’s connection guide, already rendered from its Markdown-like subset.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.apps.detail_files',
    description:
      '`bot.apps.detail` for an app that also reads connection files, sent to a customer whose service can hand them over. Adds where the files are fetched.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'app',
        type: 'STRING',
        description: 'The app’s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'description',
        type: 'STRING',
        description:
          'Retired: an app no longer has a short description, so this is never filled. Kept declared so a saved text that still names it renders nothing for it instead of a literal token.',
        required: false,
        repeatable: false,
      },
      {
        token: 'guide',
        type: 'STRING',
        description:
          'The operator’s connection guide, already rendered from its Markdown-like subset.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.apps.download_button',
    description: 'URL button to the app’s official download link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.alternative_button',
    description: 'URL button to the app’s store listing or alternative link, when one is set.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.help_button',
    description: 'URL button to the app’s video or help page, when one is set.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.back_button',
    description: 'From one app back to its platform’s list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.platforms_button',
    description: 'Back to the platform choice.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.apps.not_found',
    description:
      'A tapped app that is no longer offered: removed, disabled, or never this tenant’s. One sentence for all three.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.main_button',
    description: 'Back to the main menu, from any customer screen.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.heading',
    description: 'The heading over the tenant’s active FAQ entries.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.item',
    description:
      'One FAQ entry. The number is a STRING because it is a keycap emoji for 1–10 and a ' +
      'plain figure afterwards; the question and answer are the operator’s rows, rendered ' +
      'as written. Entries are split across messages at item boundaries only.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'STRING',
        description: 'The entry’s position marker.',
        required: true,
        repeatable: false,
      },
      {
        token: 'question',
        type: 'STRING',
        description: 'The question, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'answer',
        type: 'STRING',
        description: 'The answer, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.faq.footer',
    description: 'The line after the last FAQ entry, pointing at support.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_1_question',
    description:
      'Seeded FAQ 1, question. Copied into `support_faqs` once per tenant, then owned by the operator.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_1_answer',
    description: 'Seeded FAQ 1, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_2_question',
    description: 'Seeded FAQ 2, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_2_answer',
    description: 'Seeded FAQ 2, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_3_question',
    description: 'Seeded FAQ 3, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_3_answer',
    description: 'Seeded FAQ 3, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_4_question',
    description: 'Seeded FAQ 4, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_4_answer',
    description: 'Seeded FAQ 4, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_5_question',
    description: 'Seeded FAQ 5, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_5_answer',
    description: 'Seeded FAQ 5, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_6_question',
    description: 'Seeded FAQ 6, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_6_answer',
    description: 'Seeded FAQ 6, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_7_question',
    description: 'Seeded FAQ 7, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_7_answer',
    description: 'Seeded FAQ 7, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_8_question',
    description: 'Seeded FAQ 8, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_8_answer',
    description: 'Seeded FAQ 8, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_9_question',
    description: 'Seeded FAQ 9, question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.default_9_answer',
    description: 'Seeded FAQ 9, answer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.faq.page',
    description:
      'One message of the FAQ screen: the parts are composed in application code from ' +
      '`bot.faq.heading`, `bot.faq.item` and `bot.faq.footer`, split at item boundaries, ' +
      'and each part is sent through this wrapper — the way `bot.admin.receipt` carries ' +
      'rendered sections. Nothing rendered is persisted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'content',
        type: 'STRING',
        description: 'The rendered part, whole.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.contact_button',
    description:
      'Opens the tenant’s first support account in Telegram. A URL button, drawn only when `support.accounts` names one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.contact',
    description: 'The support screen when no FAQ is active: the contact action alone.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.unconfigured',
    description:
      'No support account is configured. Says so rather than drawing a button that opens nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.handoff_notice',
    description:
      'Roadmap A4: the one message a Telegram Business conversation gets when the support AI hands it to a person — sent from the business account at most once per handoff, never if a person answered first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_link_account',
    description:
      'Phase 4 PR-1: what the support AI sends, instead of handing off, when a Telegram Business customer NEXA cannot link to an account asks about their own service, traffic, expiry or link: one message with the bot\u2019s start link, where they sign in and see it themselves.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'botLink',
        type: 'STRING',
        description: 'The bot\u2019s start link (https://t.me/<bot>?start=support).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_subscription_link',
    description:
      'Phase 4 PR-3: the customer’s own subscription link as the support AI sends it in a Telegram Business chat (get_subscription_link) — the same link «سرویس\u200cهای من» shows, as plain text (a Business message has no HTML), only to a linked customer and only for their own service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The service’s panel username, as the service card shows it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'link',
        type: 'STRING',
        description: 'The service’s subscription link.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_choose_subscription',
    description:
      'Direct a linked customer to their authenticated service list when a subscription request is ambiguous.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_files_in_bot',
    description:
      'Phase 4 PR-3: instead of a link, for a service on a «فقط فایل، بدون لینک ساب» panel: the connection files are taken in the bot (a button opens that service there).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The service’s panel username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_diagnostic_choose',
    description:
      'Asks a customer to find the affected service in their authenticated list and provide its name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_platform',
    description: 'Asks which device and operating system the customer is using.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_app',
    description: 'Asks which connection application the customer is using.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_symptom',
    description: 'Asks what happens when the customer attempts to use the service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_error',
    description: 'Asks for the exact saved error text without identifiers or credentials.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_expired',
    description: 'Describes verified expiry and points to authorized service settings.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_exhausted',
    description: 'Describes verified quota exhaustion and points to authorized service settings.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_pending',
    description: 'Describes verified pending provisioning of the selected service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_diagnostic_account_unverified',
    description: 'Explains a local account check could not establish current service eligibility.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_followup_invite',
    description: 'Invites the customer to state an additional support question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_review_estimate',
    description: 'Owner-configured TonPays Telegram receipt review estimate, without a guarantee.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minutes',
        type: 'STRING',
        description: 'The estimated number of minutes after the provider acknowledged the receipt.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_review_exceeded',
    description: 'A TonPays Telegram receipt is still pending past its configured review estimate.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_provisioning_pending',
    description: 'Confirmed payment with an owned service explicitly waiting for provisioning.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_provisioning_unreconciled',
    description:
      'Confirmed payment with an owned service whose provisioning outcome requires reconciliation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_purchase_details',
    description:
      'The locally recorded terms of the purchased service, from the owned order snapshot.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'plan',
        type: 'STRING',
        description: 'The order line title.',
        required: true,
        repeatable: false,
      },
      {
        token: 'traffic',
        type: 'STRING',
        description: 'The purchased traffic allowance.',
        required: true,
        repeatable: false,
      },
      {
        token: 'validity',
        type: 'STRING',
        description: 'The purchased duration.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_refund_none',
    description: 'The owned payment has no refund locally recorded by Nexa.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_refund_status',
    description: 'A recorded refund amount grouped by state and currency for an owned payment.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'state',
        type: 'STRING',
        description: 'The recorded refund state in Persian.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'STRING',
        description: 'The formatted sum for this state and currency.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_refund_review',
    description:
      'The order or payment has recorded refund activity and support is checking its effect on service delivery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_status_line',
    description:
      'Phase 4 PR-3: one of the customer’s own latest payments, as the support AI reports it (payment_status): tracking code, amount, state and route, never a promise.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The payment’s tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'STRING',
        description: 'The amount, formatted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'state',
        type: 'STRING',
        description: 'The payment’s state in Persian.',
        required: true,
        repeatable: false,
      },
      {
        token: 'route',
        type: 'STRING',
        description: 'How it was paid, in Persian.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_status_none',
    description:
      'Phase 4 PR-3: payment_status found no payment of this customer in the last two weeks.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_under_review',
    description:
      'Phase 4 PR-3, check-before-handoff: a «paid but not received» customer whose payment is under review or waiting for the gateway — said once, no outcome promised, then a person takes over.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The payment’s tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'STRING',
        description: 'The amount, formatted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'route',
        type: 'STRING',
        description: 'The locally recorded display name for this payment route.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_delivered',
    description:
      'Phase 4 PR-3, check-before-handoff: the payment is confirmed and its service delivered; the service’s link or files button follows, with «مشکل حل شد؟».',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The payment’s tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The delivered service’s panel username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_provisioned_status',
    description: 'The locally recorded paid and provisioned state of an owned service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The payment’s tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The provisioned service’s panel username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_telegram_delivery_confirmed',
    description: 'Telegram delivery was recorded for this customer’s purchased service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_settled_pending',
    description:
      'Phase 4 PR-3, check-before-handoff: the payment is confirmed but its service is not delivered yet (or it settled something else) — said once, no outcome promised, then a person takes over.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'code',
        type: 'STRING',
        description: 'The payment’s tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'STRING',
        description: 'The amount, formatted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_payment_not_found',
    description:
      'Phase 4 PR-3, check-before-handoff: no matching payment was found; asks ONCE for the receipt, the tracking code or the amount and time. The next message goes to a person.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_older_choices',
    description:
      'How to request the next page of owned payment choices within the same support thread.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_payment_unlinked',
    description:
      'Phase 4 PR-3, check-before-handoff: a «paid but not received» customer NEXA cannot link to an account — the bot link, and a person takes over.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'botLink',
        type: 'STRING',
        description: 'The bot’s start link.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.support.ai_unsupported_content',
    description:
      'Phase 4 PR-3: a voice message, sticker or non-image file in a Telegram Business chat: the support AI asks the customer to type the question (it cannot listen to voice). The conversation stays with the AI.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_label',
    description:
      'Phase 4 PR-3: the first line of an automatic reply when support.ai.label_enabled is on — says an assistant wrote it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_feedback_question',
    description:
      'Phase 4 PR-3: the last line of an automatic answer when support.ai.feedback_enabled is on, above 👍 / 👎.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_feedback_thanks',
    description: 'Phase 4 PR-3: the short notice a 👍 tap gets.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_feedback_handoff',
    description: 'Phase 4 PR-3: the short notice a 👎 tap gets — a person will look.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_human_requested',
    description: 'Phase 4 PR-3: the short notice a «👤 پشتیبان انسانی» tap gets.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_service',
    description: 'Support incident response for service location.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_network',
    description: 'Support incident response for access network.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_app',
    description: 'Support incident response for client application.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_os',
    description: 'Support incident response for device platform.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_gateway',
    description: 'Support incident response for payment method.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_active',
    description:
      'Support incident response for default public notice for a matched connection incident.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_overdue',
    description:
      'One cautious notice when an open incident is past its review time. Claims no current status.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_ask_both',
    description:
      'Appended to the overdue notice: the application and the error, when neither is known.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_ask_app',
    description: 'Appended to the overdue notice: the application only.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_ask_error',
    description: 'Appended to the overdue notice: the error only.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_followup',
    description:
      'Default text of an administrator-approved follow-up after an incident is resolved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_optout',
    description: 'How to stop incident follow-up. Appended to every follow-up.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_optout_done',
    description: 'Confirms that incident follow-up was stopped.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.emergency_granted',
    description:
      'The panel confirmed the one-time emergency recharge. Promises no amount, duration or connection.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.emergency_used',
    description:
      'The one-time emergency recharge is not available for this period. The next step is a renewal.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_gateway_active',
    description:
      'Support incident response for matched gateway notice without a claim about payment.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_gateway_resolved',
    description:
      'Support incident response for gateway recovery without confirming account status.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_resolved_error',
    description: 'Support incident response for personal error after recovery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_resolved_os',
    description: 'Support incident response for missing platform after recovery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_resolved_app',
    description: 'Support incident response for missing client after recovery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_resolved_network',
    description: 'Support incident response for missing network after recovery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_incident_resolved_retry',
    description: 'Support incident response for check another network after recovery.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_callback_stale',
    description:
      'Phase 4 PR-3: the short notice a support-AI button gets when it no longer applies (the conversation moved on, or the tap is not from this chat).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_human',
    description:
      'Phase 4 PR-3: the button under an automatic reply that hands the conversation to a person.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_yes',
    description: 'Phase 4 PR-3: 👍 under «مشکل حل شد؟».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_no',
    description: 'Phase 4 PR-3: 👎 under «مشکل حل شد؟».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_buy',
    description: 'Phase 4 PR-3: a URL button into the bot’s catalogue.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_renew',
    description: 'Phase 4 PR-3: a URL button into the bot’s renewal of one service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_add_traffic',
    description: 'Phase 4 PR-3: a URL button into the bot’s traffic packages for one service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_add_time',
    description: 'Phase 4 PR-3: a URL button into the bot’s time packages for one service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_change_location',
    description: 'Phase 4 PR-3: a URL button into the bot’s location change for one service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_trial',
    description:
      'Phase 4 PR-3: a URL button into the bot’s free trial (shown only to an eligible customer).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_rotate',
    description:
      'Phase 4 PR-3: a URL button into the bot’s link change for one service (the bot asks to confirm).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_topup',
    description: 'Phase 4 PR-3: a URL button into the bot’s wallet top-up.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_service_in_bot',
    description: 'Phase 4 PR-3: a URL button opening one service’s card in the bot (its files).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.ai_button_open_bot',
    description: 'Phase 4 PR-3: a URL button opening the bot.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.preinvoice',
    description:
      'The pre-invoice a customer pays from. B1: the product is described to the customer ' +
      'by ONE editable text, `{description}` (the product\u2019s own description), absent ' +
      'with no blank block left behind when the product has none. The location and ' +
      'feature blocks are still optional STRING tokens rendered from ' +
      '`bot.order.preinvoice_locations` and `bot.order.preinvoice_features` for an ' +
      'override that uses them; the default body no longer does. The ' +
      'discount and cashback lines are optional for the same reason. The price is the ' +
      'FINAL total; a discounted order shows the subtotal on its own line. The wallet ' +
      'balance is read when the card is rendered. Buttons are the payment routes the ' +
      'installation can actually perform.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'orderCode',
        type: 'STRING',
        description:
          'Round 4 (PR-C): the order\u2019s 8-character public code — the code the customer ' +
          'quotes to support and every operator surface prints. Absent only for an order the ' +
          'code backfill has not reached.',
        required: false,
        repeatable: false,
      },
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The reserved or existing username; absent until one is chosen.',
        required: false,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description: 'The product or package name, frozen on the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'Validity bought; absent for a traffic-only package.',
        required: false,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The final amount to pay.',
        required: true,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The plan’s allowance; absent for a time-only package.',
        required: false,
        repeatable: false,
      },
      {
        token: 'addedTrafficBytes',
        type: 'BYTES',
        description: 'The volume an add-traffic package adds.',
        required: false,
        repeatable: false,
      },
      {
        token: 'discountLine',
        type: 'STRING',
        description:
          'Rendered `bot.order.preinvoice_discount_line`, when a discount applies — or ' +
          '`bot.order.preinvoice_personal_discount_line` when the discount is the customer’s ' +
          'personal discount (R10 D3).',
        required: false,
        repeatable: false,
      },
      {
        token: 'cashbackLine',
        type: 'STRING',
        description: 'Rendered `bot.order.preinvoice_cashback_line`, when cashback is promised.',
        required: false,
        repeatable: false,
      },
      {
        token: 'description',
        type: 'STRING',
        description:
          'B1: the product\u2019s customer-facing description, as the operator wrote it; ' +
          'absent when the product has none (and for a package or a custom service).',
        required: false,
        repeatable: false,
      },
      {
        token: 'locationsBlock',
        type: 'STRING',
        description: 'Rendered `bot.order.preinvoice_locations`, when the product lists locations.',
        required: false,
        repeatable: false,
      },
      {
        token: 'featuresBlock',
        type: 'STRING',
        description: 'Rendered `bot.order.preinvoice_features`, when the product lists features.',
        required: false,
        repeatable: false,
      },
      {
        token: 'customBlock',
        type: 'STRING',
        description:
          'Rendered `bot.order.preinvoice_custom`, for a custom service only (Package D): the ' +
          'volume and days the customer typed and the price of each.',
        required: false,
        repeatable: false,
      },
      {
        token: 'devicesBlock',
        type: 'STRING',
        description:
          'Rendered `bot.order.preinvoice_devices`, for an extra users / devices purchase only ' +
          '(WP-A5): how many, the price of one, and the limit before and after.',
        required: false,
        repeatable: false,
      },
      {
        token: 'locationChangeBlock',
        type: 'STRING',
        description:
          'Rendered `bot.order.preinvoice_location_change`, for a paid location change only ' +
          '(WP-A6): from where, to where, and that the connection details may change.',
        required: false,
        repeatable: false,
      },
      {
        token: 'walletBalance',
        type: 'MONEY',
        description: 'The customer’s balance in the order’s currency, read at render time.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_location_change',
    description:
      'The location change block of the pre-invoice (WP-A6): from where, to where, and that ' +
      'the connection details may change — never a promise that the link survives, because ' +
      'no panel in this release guarantees it. Read from the change request’s own ' +
      'snapshot, so it states what the quote was built from even after the operator edits ' +
      'the location.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'fromLocation',
        type: 'STRING',
        description: 'The location the service was in when the change was quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'toLocation',
        type: 'STRING',
        description: 'The location it will be moved to.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_devices',
    description:
      'The extra users / devices block of the pre-invoice (WP-A5): how many were bought, ' +
      'the price of one, and the limit before and after. Read from the order’s own ' +
      'snapshot, so it states what the quote was built from even after the add-on changes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'quantity',
        type: 'NUMBER',
        description: 'How many extra users / devices were bought.',
        required: true,
        repeatable: false,
      },
      {
        token: 'unitPrice',
        type: 'MONEY',
        description: 'The price of one, as quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'currentLimit',
        type: 'NUMBER',
        description: 'The limit the service held when the order was quoted.',
        required: true,
        repeatable: false,
      },
      {
        token: 'targetLimit',
        type: 'NUMBER',
        description: 'The limit the service will hold once the panel applies it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_custom',
    description:
      'The custom-service block of the pre-invoice (Package D): the location, then the volume ' +
      'and the days the customer typed, each with its price per unit and its price. Read from ' +
      "the order's own snapshot, so it states what the quote was built from even after a " +
      'rule changes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'location',
        type: 'STRING',
        description: 'The location label, as the operator wrote it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'volumeBytes',
        type: 'BYTES',
        description: 'The volume bought.',
        required: true,
        repeatable: false,
      },
      {
        token: 'pricePerGb',
        type: 'MONEY',
        description: 'The price of one GB.',
        required: true,
        repeatable: false,
      },
      {
        token: 'volumePrice',
        type: 'MONEY',
        description: 'The volume price.',
        required: true,
        repeatable: false,
      },
      {
        token: 'durationDays',
        type: 'DURATION_DAYS',
        description: 'The days bought.',
        required: true,
        repeatable: false,
      },
      {
        token: 'pricePerDay',
        type: 'MONEY',
        description: 'The price of one day.',
        required: true,
        repeatable: false,
      },
      {
        token: 'timePrice',
        type: 'MONEY',
        description: 'The time price.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_locations',
    description:
      'The pre-invoice’s locations block: the heading and the product’s ordered display locations, one per line, as the operator wrote them.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'lines',
        type: 'STRING',
        description: 'The locations, one per line.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_features',
    description:
      'The pre-invoice’s features block: the product’s ordered features, one per line, as the operator wrote them (bullets included if they typed them).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'lines',
        type: 'STRING',
        description: 'The features, one per line.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_discount_line',
    description:
      'The pre-invoice line for an applied discount: what was taken off and what the price was before.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'discount',
        type: 'MONEY',
        description: 'The amount taken off.',
        required: true,
        repeatable: false,
      },
      {
        token: 'subtotal',
        type: 'MONEY',
        description: 'The price before the discount.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_personal_discount_line',
    description:
      'R10 D3: the pre-invoice line when the order is priced with the customer’s personal ' +
      'discount — its percent, what it took off and the list price it was taken from. ' +
      'Shown INSTEAD of the generic discount line, never with it: a personal discount is ' +
      'never combined with another discount.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'The personal discount percent, 1 to 100.',
        required: true,
        repeatable: false,
      },
      {
        token: 'discount',
        type: 'MONEY',
        description: 'The amount taken off.',
        required: true,
        repeatable: false,
      },
      {
        token: 'subtotal',
        type: 'MONEY',
        description: 'The list price the percent was taken from.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.pricing.personal_discount_tag',
    description:
      'R11 A9: the short tag beside a price a customer is LISTED with their personal ' +
      'discount (R10 D3) in the rich plan table, before any order exists. Shown only when ' +
      'the personal discount wins that line’s quote, after the struck-through price it ' +
      'replaces and the discounted price, so the figure on the list is the figure on the ' +
      'invoice. Never shown otherwise. A button carries `bot.pricing.' +
      'personal_discount_button_suffix` instead (R11 hotfix).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'The personal discount percent, 1 to 100.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.pricing.personal_discount_button_suffix',
    description:
      'R11 hotfix: what follows the discounted price on a plan, renewal or package BUTTON ' +
      'a customer is listed with their personal discount (R10 D3) — «(20٪ تخفیف)». A ' +
      'button is plain text (no entities), so it shows ONE price, the one the invoice ' +
      'charges, and never the struck-through price it replaces: combining strike marks ' +
      'inside a right-to-left label split the figure into reversed runs. Shown only when ' +
      'the personal discount wins that line’s quote. Never shown otherwise.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'The personal discount percent, 1 to 100.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.order.preinvoice_cashback_line',
    description: 'The pre-invoice line for a promised cashback, credited only after delivery.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'cashback',
        type: 'MONEY',
        description: 'The cashback promised.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_button',
    description:
      'Pay through an external gateway. Drawn only when at least one REAL external route (TonPays, WP11A) is active, configured and allows the purchase.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_choose',
    description:
      'The external-gateway chooser heading. Reachable only when more than one real external route is offered.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.route_name_manual_transfer',
    description:
      'The product’s own name for the card-to-card route, used when the operator set no display name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * WP11A — the external gateway (TonPays), `docs/tonpays-gateway-audit.md` §5.8. None of
   * these says the customer has paid until the payment is CONFIRMED by the gateway's own
   * inquiry, and none names TonPays' amount fields: the amount is the payment's own.
   */
  {
    key: 'bot.payment.route_name_tonpays',
    description:
      'The product’s own name for the TonPays WEBSITE route (`TONPAYS`), used when the operator set no display name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.route_name_tonpays_telegram',
    description:
      'The product’s own name for the TonPays TELEGRAM route (`TONPAYS_TELEGRAM`, a card-to-card transfer shown in the bot), used when the operator set no display name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.route_name_tonpays_v2',
    description: 'Default customer-facing name of the independent TonPays V2 payment route.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * NOWPayments (`docs/nowpayments-gateway-audit.md` §5.8). The customer chooses the coin on
   * NOWPayments' own page; none of these names an asset, a crypto amount or the provider's
   * figures, and none says paid until the payment is CONFIRMED by the provider's own read.
   */
  {
    key: 'bot.payment.route_name_nowpayments',
    description:
      'The product’s own name for the NOWPayments crypto route (`NOWPAYMENTS`), used when the operator set no display name. The owner’s label: «💳 پرداخت با ارز دیجیتال».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.nowpayments_pay_button',
    description:
      'NOWPayments: the URL button that opens the hosted invoice, where the customer chooses the coin. The owner’s label: «💳 پرداخت با ارز دیجیتال». Isolated from the generic pay button so the central inline-button registry can take it over as `payment.nowpayments_open`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.nowpayments_in_review',
    description:
      'NOWPayments: the provider reported the customer’s coins on their way (seen on chain, confirming or being forwarded) before the deadline, and the bounded review window is open while the chain confirms them. Shows the payable and the end of the window. It invites no new payment and never says paid, failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'The payment’s own payable (principal plus any fee), from Nexa’s snapshot — never a crypto figure.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reviewUntil',
        type: 'DATETIME',
        description:
          'The end of the review window: twenty-four hours from when the coins were first seen, frozen.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.nowpayments_review_unresolved',
    description:
      'NOWPayments: the payment needs a person — the provider reported an amount that does not match the invoice (a partial payment), or the confirmation window ended without a final answer. Nothing has failed and nothing was settled; the operator is reconciling it. It must tell the customer not to pay again, and never says failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * CentralPay (`docs/centralpay-gateway-audit.md` §5.8). None of these says paid until the
   * payment is CONFIRMED by CentralPay's own verify, and none names the customer's card.
   */
  {
    key: 'bot.payment.route_name_centralpay',
    description:
      'The product’s own name for the CentralPay route (`CENTRALPAY`), used when the operator set no display name. The owner’s label: «💳 پرداخت با CentralPay».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.centralpay_pay_button',
    description:
      'CentralPay: the URL button that opens the payment page CentralPay returned. The owner’s label: «💳 پرداخت با CentralPay». Isolated from the generic pay button so the central inline-button registry can take it over as `payment.centralpay_open`.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.centralpay_review_unresolved',
    description:
      'CentralPay: the payment needs a person — CentralPay’s verify reported an amount, a customer or a reference that does not match this payment. Nothing has failed and nothing was settled; the operator is reconciling it. It must tell the customer not to pay again, and never says failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * TetraPay (`docs/tetrapay-gateway-audit.md`). None of these says paid until the payment is
   * CONFIRMED by TetraPay's own verify. The pay and check buttons are the generic ones
   * («💳 پرداخت آنلاین», «🔄 بررسی وضعیت پرداخت»).
   */
  {
    key: 'bot.payment.route_name_tetrapay',
    description:
      'The product’s own name for the TetraPay route (`TETRAPAY`), used when the operator set no display name: «درگاه تتراپی».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tetrapay_review_unresolved',
    description:
      'TetraPay: the payment needs a person — TetraPay’s verify reported a paid payment whose amount or order id does not match this payment. Nothing has failed and nothing was settled; the operator is reconciling it. It must tell the customer not to pay again, and never says failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tetrapay_daily_limit',
    description:
      'TetraPay: the provider refused to create the payment because its daily limit was reached. The route is hidden until 00:00 Tehran time and returns by itself; nothing was charged. It tells the customer to choose another method or try again tomorrow.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tetrapay_amount_out_of_range',
    description:
      'TetraPay: the provider refused the amount as outside its range. Shows the provider’s own minimum and maximum converted to Toman (a bound it did not state is dropped with its line). Nothing was charged.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'min',
        type: 'MONEY',
        description:
          'The smallest amount TetraPay accepts, converted from rial to Toman. Optional.',
        required: false,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'MONEY',
        description: 'The largest amount TetraPay accepts, converted from rial to Toman. Optional.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * Rialit (`docs/rialit-gateway-audit.md`). None of these says paid until the payment is
   * CONFIRMED by Rialit's own status read. The pay and check buttons are the generic ones
   * («💳 پرداخت آنلاین», «🔄 بررسی وضعیت پرداخت»).
   */
  {
    key: 'bot.payment.route_name_rialit',
    description:
      'The product’s own name for the Rialit route (`RIALIT`), used when the operator set no display name: «درگاه ریالیت».',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * The custom gateway (Round 10 C1, `docs/protocols/custom-gateway.md`). Only its fallback name
   * is its own: its invoice, review and refusal screens are the generic `bot.payment.gateway_*`
   * ones, because what a bridge says is Nexa's protocol, not a provider's own words.
   */
  {
    key: 'bot.payment.route_name_custom',
    description:
      'The product’s own name for the custom-gateway route (`CUSTOM`), used when the operator set no display name: «درگاه پرداخت». The operator is expected to name the route after the payment service behind their bridge.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.rialit_review_unresolved',
    description:
      'Rialit: the payment needs a person — Rialit’s status read reported a paid payment whose amount, payer amount or order id does not match this payment. Nothing has failed and nothing was settled; the operator is reconciling it. It must tell the customer not to pay again, and never says failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.rialit_amount_out_of_range',
    description:
      'Rialit: the amount to pay (the order or top-up plus any gateway fee) is outside the range Rialit accepts, so no payment was asked for and nothing was charged. Shows Rialit’s minimum and maximum in Toman and asks for another amount or another method.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'min',
        type: 'MONEY',
        description: 'The smallest amount Rialit accepts, in Toman.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'MONEY',
        description: 'The largest amount Rialit accepts, in Toman.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.rialit_misconfigured',
    description:
      'Rialit: the gateway is misconfigured — both this bot’s gateway fee and Rialit’s own payer fee would have been charged (only one side may charge), or Rialit’s payer figures did not add up — so the payment link was NOT shown and nothing can be paid through it. The method is unavailable until the operator fixes the settings; nothing was charged. It asks the customer to choose another method.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * Package A — Telegram Stars (`docs/package-a-telegram-stars-audit.md`). A Star is never
   * shown as the sales currency: the Toman figures are Nexa's snapshot, and the Star
   * figure is the conversion the invoice asks for.
   */
  {
    key: 'bot.payment.route_name_telegram_stars',
    description:
      'The product’s own name for the Telegram Stars route, used when the operator set no display name.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.stars_invoice_order',
    description:
      'The Telegram Stars invoice summary for an ORDER with no gateway fee: the amount in the sales currency, the Stars asked for, and the deadline. The invoice itself arrives as its own Telegram message. It must say the payment counts only once Telegram confirms it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'Principal plus fee, in the sales currency, from the snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'stars',
        type: 'NUMBER',
        description: 'The Stars the invoice asks for: ceil(payable / the snapshotted rate).',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.stars_invoice_order_fee',
    description:
      'The Telegram Stars invoice summary for an ORDER whose route charges a customer fee: the order amount, the fee, the payable, the Stars and the deadline.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'The principal from Nexa’s snapshot: the order total, or the top-up the wallet receives.',
        required: true,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description: 'The customer’s gateway fee snapshotted on this attempt.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'Principal plus fee, in the sales currency, from the snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'stars',
        type: 'NUMBER',
        description: 'The Stars the invoice asks for: ceil(payable / the snapshotted rate).',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.stars_invoice_topup',
    description:
      'The Telegram Stars invoice summary for a wallet TOP-UP with no gateway fee: the amount the wallet receives, the Stars asked for, and the deadline.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'Principal plus fee, in the sales currency, from the snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'stars',
        type: 'NUMBER',
        description: 'The Stars the invoice asks for: ceil(payable / the snapshotted rate).',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.stars_invoice_topup_fee',
    description:
      'The Telegram Stars invoice summary for a wallet TOP-UP whose route charges a customer fee: the top-up amount, the fee, the payable, the Stars and the deadline. It must say the fee is not credited to the wallet.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'The principal from Nexa’s snapshot: the order total, or the top-up the wallet receives.',
        required: true,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description: 'The customer’s gateway fee snapshotted on this attempt.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'Principal plus fee, in the sales currency, from the snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'stars',
        type: 'NUMBER',
        description: 'The Stars the invoice asks for: ceil(payable / the snapshotted rate).',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.stars_invoice_title',
    description:
      'The title of the Telegram Stars invoice message (Telegram allows 1–32 characters).',
    format: 'PLAIN_TEXT',
    placeholders: [],
    maxLength: 32,
  },
  {
    key: 'bot.payment.stars_invoice_description',
    description:
      'The description of the Telegram Stars invoice message (Telegram allows 1–255 characters). It names no customer, order number or secret.',
    format: 'PLAIN_TEXT',
    placeholders: [],
    maxLength: 255,
  },
  {
    key: 'bot.payment.stars_price_label',
    description: 'The label of the one price line on the Telegram Stars invoice.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.checkout_in_progress',
    description:
      'Answers a customer who asked to cancel, withdraw or pay otherwise for an order whose ' +
      'Telegram Stars payment was approved at checkout a moment ago. The charge is on its way; ' +
      'it asks them to wait a minute and look again. It must not say the order was cancelled ' +
      'or that anything was refunded.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.stars_precheckout_refused',
    description:
      'The sentence Telegram shows when Nexa declines a Stars pre-checkout: the invoice can no longer be paid (expired, closed, or not this customer’s). One sentence for every reason, so it reveals nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.refund.digital_stars_completed',
    description: 'Reports a confirmed Telegram Stars refund of a digital order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.digital_delivered',
    description:
      'The purchased digital stock was delivered to the authorized order. This notice carries no stock or private customer inputs.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.digital_preparing',
    description:
      'A paid digital order is waiting for an operator to deliver it, wholly or in part. Carries no order content.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.order.digital_refunded',
    description:
      'The money of a digital order was given back, by the way it was paid or to the wallet. Carries no amount.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.digital_stars_out_of_stock',
    description:
      'An authenticated Stars pre-checkout matched its digital order, but the full quantity could no longer be reserved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.fx_unavailable',
    description:
      'Answers a customer who chose a route priced by the central exchange rate while no ' +
      'usable rate exists (package FX): every source is down and the last quote is past ' +
      'the stale limit, or the rate feature is off. It asks them to try again shortly or ' +
      'pay another way, and says nothing about which source failed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_preparing',
    description:
      'Answers a customer who chose an external gateway while the invoice is still being ' +
      'created by the background worker (no external call is made while Telegram waits). ' +
      'R2: the SAME message is edited into the invoice by the worker as soon as it is ready, ' +
      'so it says the link will appear here; the check button stays as a fallback. It must ' +
      'not say anything was paid or charged.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_invoice',
    description:
      'The external gateway invoice, with the pay button beneath it. The amount is the ' +
      'payment’s own frozen amount and the deadline is Nexa’s own seventy-minute limit. It ' +
      'must say that a payment counts only once the gateway has confirmed it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'MONEY',
        description: 'The payment’s own amount, from Nexa’s snapshot.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'TonPays V2: the purchase or the top-up, when something is charged on top of it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description: 'TonPays V2: this shop’s own gateway fee, when there is one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'providerFee',
        type: 'MONEY',
        description: 'TonPays V2: what TonPays adds to the invoice, when it adds anything.',
        required: false,
        repeatable: false,
      },
      {
        token: 'ways',
        type: 'NUMBER',
        description:
          'TonPays V2: how many links open this same invoice, when there is more than one.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_invoice_order_fee',
    description:
      'The external gateway invoice for an ORDER whose route charges a customer fee (WP18): the order amount, the gateway fee and the payable, as three lines. Used only when the snapshotted fee is above zero.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'The principal from Nexa’s snapshot: the order total, or the top-up the wallet receives.',
        required: true,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description: 'The customer’s gateway fee snapshotted on this attempt.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'What the gateway invoice asks for: principal plus fee.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_invoice_topup_fee',
    description:
      'The external gateway invoice for a WALLET TOP-UP whose route charges a customer fee (WP18): the top-up amount the wallet receives, the gateway fee and the payable. Used only when the snapshotted fee is above zero.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description:
          'The principal from Nexa’s snapshot: the order total, or the top-up the wallet receives.',
        required: true,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description: 'The customer’s gateway fee snapshotted on this attempt.',
        required: true,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description: 'What the gateway invoice asks for: principal plus fee.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this attempt stops being payable (Nexa’s deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_pay_button',
    description:
      'The URL button that opens the gateway’s invoice page (web link when the gateway ' +
      'returned one, else its Telegram link).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_web_pay_button',
    description:
      'The link that opens a TonPays invoice on its website, shown beside the bot’s link.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_bot_pay_button',
    description:
      'TonPays (website route): the URL button that opens the invoice in TonPays’ own Telegram bot, drawn when the route’s «لینک پرداخت» is set to the bot. The web link keeps the generic pay button (`bot.payment.gateway_pay_button`).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_check_button',
    description:
      'Asks this installation to check the attempt again. It reads the stored state and ' +
      'brings the next gateway inquiry forward; it never calls the gateway while Telegram waits.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_confirmed',
    description:
      'The gateway’s inquiry confirmed the payment and it has been recorded. For an order, ' +
      'delivery follows separately; for a top-up, the wallet is credited.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_late_credited_screen',
    description:
      'R5A item 4: what the payment\u2019s own invoice message says once the gateway approved the ' +
      'payment after it had closed and the amount was credited to the wallet \u2014 the screen the ' +
      'customer would otherwise still read as expired or unresolved. No figure: the amount and ' +
      'balance are in the separate notice (`bot.payment.gateway_late_credited`).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment\u2019s public tracking code, `paymentTrackingCode` of the payment.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_failed',
    description:
      'The gateway definitively did not approve this attempt. Sent by the customer ' +
      'notification lane and shown on a check. Says nothing was recorded from this attempt ' +
      'and that the customer may pay again; it never says an order was cancelled.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_unavailable',
    description:
      'The gateway cannot be used right now because of the installation’s own configuration ' +
      '(or the gateway account). Never phrased as the customer’s payment failing.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.amount_below_minimum',
    description: 'A selected payment method requires a larger amount.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'Amount due.',
        required: true,
        repeatable: false,
      },
      {
        token: 'limit',
        type: 'MONEY',
        description: 'Route minimum.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.amount_above_maximum',
    description: 'A selected payment method requires a smaller amount.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'Amount due.',
        required: true,
        repeatable: false,
      },
      {
        token: 'limit',
        type: 'MONEY',
        description: 'Route maximum.',
        required: true,
        repeatable: false,
      },
    ],
  },
  /*
   * Round 11 A8: the gateway said in so many words that it is rate limited (a readable
   * rate-limit code), Nexa asked again with the SAME order id and was refused each time, so the
   * attempt ended with NO invoice. Retryable: a new tap opens a new attempt, and since this one
   * provably created nothing, the customer cannot end up with two invoices.
   */
  {
    key: 'bot.payment.gateway_busy',
    description:
      'The gateway is busy (it refused to create the invoice because of its own rate limit), ' +
      'so no invoice was made and nothing was charged. The customer may try again in a minute. ' +
      'Never phrased as the customer\u2019s payment failing.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment\u2019s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_unknown',
    description:
      'The gateway’s answer to creating the invoice was lost, so no payment link can be ' +
      'shown for this attempt. Nothing is recorded as paid; the customer may start again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * F3 (round N): the gateway answered that it created the invoice, but returned no link a
   * customer can open (none, or none over https). Distinct from `gateway_unknown`, whose
   * answer was never received: this one WAS received, and saying otherwise is untrue.
   */
  {
    key: 'bot.payment.gateway_no_link',
    description:
      'The gateway reported the invoice created but returned no payment link that can be ' +
      'opened, so it cannot be paid from here. Nothing is recorded as paid; the customer may ' +
      'start again, which opens a new attempt rather than handing this one back.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_closed',
    description:
      'This attempt can no longer be paid: its deadline passed or it was closed. The order, ' +
      'when there is one, is not cancelled by this; the customer may start a new payment.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * TonPays Telegram (`TONPAYS_TELEGRAM`, `docs/tonpays-telegram-gateway-audit.md` §8, §9.6).
   * A payee card shown in the bot, a receipt sent to TONPAYS, and the provider review window.
   * None of these says the customer has paid until the payment is CONFIRMED by TonPays'
   * own inquiry, and none of them renders TonPays' figure as what Nexa settles.
   */
  {
    key: 'bot.payment.tonpays_v2_card_invoice',
    description:
      'TonPays V2 custom Telegram invoice with its exact rial amount and destination card.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'amountRial',
        type: 'STRING',
        description: 'Exact rial amount.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description: 'Exact whole toman equivalent, when available.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardGrouped',
        type: 'STRING',
        description: 'Destination card number in four groups.',
        required: true,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'Destination card holder.',
        required: false,
        repeatable: false,
      },
      {
        token: 'bankName',
        type: 'STRING',
        description: 'Destination card bank.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description: 'Payment deadline in the tenant’s time zone.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.open_invoice_notice',
    description: 'A new Telegram payment request is blocked by an unfinished previous invoice.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'payable',
        type: 'MONEY',
        description: 'Previous payment total.',
        required: true,
        repeatable: false,
      },
      {
        token: 'remainingRial',
        type: 'STRING',
        description: 'Active remaining amount in rial.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'Current destination card, when payable.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'Current destination card holder.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'Previous invoice deadline.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Previous payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_partial_review',
    description:
      'Last recorded short payment after the payment window. No new transfer instructions.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'reference',
        required: true,
        repeatable: false,
      },
      {
        token: 'finalRial',
        type: 'STRING',
        description: 'finalRial',
        required: true,
        repeatable: false,
      },
      {
        token: 'paidRial',
        type: 'STRING',
        description: 'paidRial',
        required: true,
        repeatable: false,
      },
      {
        token: 'remainingRial',
        type: 'STRING',
        description: 'remainingRial',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'expiresAt',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_waiting_for_evidence',
    description:
      'TonPays V2 payment requires authoritative confirmation before delivery or wallet credit.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_verify',
    description:
      'TonPays V2 asks the payer to verify their card on its own page before it shows a card to ' +
      'pay to. NEXA never asks for an identity number or a birth date.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amountRial',
        type: 'STRING',
        description: 'The exact amount that will be payable, in rial.',
        required: true,
        repeatable: false,
      },
      {
        token: 'attemptsLeft',
        type: 'NUMBER',
        description: 'How many failed attempts the provider still allows.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When this invoice stops being payable. Verifying does not extend it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_verify_button',
    description: 'Opens the provider’s verification page.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_verification_blocked',
    description:
      'The payer used every verification attempt; this invoice cannot be paid. Nothing was taken.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_invoice_replaced',
    description: 'An older TonPays V2 invoice message after a new next-step message was delivered.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_receipt_options_button',
    description: 'Opens the separate supplemental receipt screen during provider review.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_receipt_options',
    description: 'Shows the supplemental receipt option for a TonPays V2 invoice in review.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_supplemental_receipt_button',
    description: 'Starts capture of a supplemental receipt while TonPays V2 is reviewing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_receipt_prompt',
    description: 'Asks for a TonPays V2 transfer receipt in JPEG, PNG or WebP, up to 10 MB.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'closesAt',
        type: 'DATETIME',
        description: 'When this receipt request stops accepting an image.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_withdraw_button',
    description: 'Opens the underpayment withdrawal and refund confirmation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_withdraw_confirm',
    description:
      'Explains the effect of withdrawing an underpaid invoice before proceeding to TonPays.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_withdraw_continue_button',
    description: 'Continues to the TonPays page to request a refund after withdrawal.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_page_button',
    description: 'Opens the provider’s page for getting back a transfer it did not accept.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_card_prompt',
    description:
      'TonPays V2 explicitly confirmed destination card for the independent overpayment refund.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_destination_due',
    description:
      'Destination registration for a known TonPays V2 overpayment, independent of the order deadline.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amountRial',
        type: 'STRING',
        description: 'Excess amount in exact rial.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_pending',
    description: 'The separate TonPays V2 overpayment is awaiting provider processing.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amountRial',
        type: 'STRING',
        description: 'Excess amount in exact rial.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
      {
        token: 'maskedCard',
        type: 'STRING',
        description: 'Masked destination card.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_paid',
    description: 'Provider-confirmed return of the separate TonPays V2 overpayment.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amountRial',
        type: 'STRING',
        description: 'Provider-confirmed refund amount in exact rial.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_rejected',
    description: 'TonPays V2 explicitly rejected the separate overpayment refund.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.tonpays_v2_refund_cancelled',
    description: 'TonPays V2 explicitly cancelled the separate overpayment refund.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description: 'Public payment tracking code.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_invoice',
    description:
      'The TonPays Telegram card-to-card invoice (`docs/tonpays-telegram-gateway-audit.md` §8.1). R8 A2 (owner-approved layout): the EXACT amount to transfer in RIAL (`{amountRial}`, required) with the same amount in Toman beside it, the payee card grouped four by four, the holder, the deadline’s time and the tracking code — and no fee breakdown: the fee is already inside the exact amount, and the word for it is not on this screen. Beneath: copy the amount (rial digits), copy the card (sixteen digits), change the card when allowed, send the receipt, cancel, main menu. It must say the payment is confirmed automatically only on the exact amount, and never that anything was paid. `{principal}`, `{fee}`, `{payable}`, `{transferAmount}`, `{cardNumber}` and `{expiresAt}` stay declared and supplied so an override written for the earlier layout still renders.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C): `paymentTrackingCode` of the payment, ' +
          'never the stored reference itself. The same code on every screen of this payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description: 'The principal from Nexa’s snapshot, shown only when a gateway fee applies.',
        required: false,
        repeatable: false,
      },
      {
        token: 'fee',
        type: 'MONEY',
        description:
          'The customer’s gateway fee snapshotted on this attempt, shown only when above zero.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the payment is for: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Not required since R6 item 2 — the exact amount to transfer is `{transferAmount}` — but always supplied.',
        required: false,
        repeatable: false,
      },
      {
        token: 'transferAmount',
        type: 'STRING',
        description:
          'R6 item 2: the EXACT amount to transfer, as bare ASCII digits with no separators and no unit (a banking app and TonPays\u2019 automatic approval take only that figure). TonPays\u2019 `final_amount` when it sent one, else the payable. The default bodies show it in <code> so it copies on tap. Provider metadata for display: it is never what Nexa settles or credits.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'The payee card TonPays named for this attempt, exactly as it sent it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'The card holder’s name TonPays sent, when it sent one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardGrouped',
        type: 'STRING',
        description:
          'R8 A2: the payee card as sixteen Latin digits in four groups of four (`5859 8318 8743 8546`), or exactly as TonPays sent it when it is not sixteen digits. The copy button carries the digits without spaces.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_receipt_sent',
    description:
      'TonPays Telegram: the customer’s receipt is on its way to TonPays, or TonPays received it without opening a review. Nothing is confirmed; the check button reads the stored state. Never says paid.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the payment is for: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Not required since R6 item 2 — the exact amount to transfer is `{transferAmount}` — but always supplied.',
        required: false,
        repeatable: false,
      },
      {
        token: 'transferAmount',
        type: 'STRING',
        description:
          'R6 item 2: the EXACT amount to transfer, as bare ASCII digits with no separators and no unit (a banking app and TonPays\u2019 automatic approval take only that figure). TonPays\u2019 `final_amount` when it sent one, else the payable. The default bodies show it in <code> so it copies on tap. Provider metadata for display: it is never what Nexa settles or credits.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_receipt_refused',
    description:
      'TonPays Telegram: TonPays did not accept the last image as a receipt (or it could not be sent), so the customer is asked to send a clear photo again before the deadline. The card is shown again.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the payment is for: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Not required since R6 item 2 — the exact amount to transfer is `{transferAmount}` — but always supplied.',
        required: false,
        repeatable: false,
      },
      {
        token: 'transferAmount',
        type: 'STRING',
        description:
          'R6 item 2: the EXACT amount to transfer, as bare ASCII digits with no separators and no unit (a banking app and TonPays\u2019 automatic approval take only that figure). TonPays\u2019 `final_amount` when it sent one, else the payable. The default bodies show it in <code> so it copies on tap. Provider metadata for display: it is never what Nexa settles or credits.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'The payee card TonPays named for this attempt, exactly as it sent it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'The card holder’s name TonPays sent, when it sent one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardGrouped',
        type: 'STRING',
        description:
          'R8 A2: the payee card as sixteen Latin digits in four groups of four (`5859 8318 8743 8546`), or exactly as TonPays sent it when it is not sixteen digits. The copy button carries the digits without spaces.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_changing',
    description:
      'TonPays Telegram: the customer asked for another card and the request is with TonPays; the new card replaces this message when it arrives. Says nothing was paid.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the payment is for: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Not required since R6 item 2 — the exact amount to transfer is `{transferAmount}` — but always supplied.',
        required: false,
        repeatable: false,
      },
      {
        token: 'transferAmount',
        type: 'STRING',
        description:
          'R6 item 2: the EXACT amount to transfer, as bare ASCII digits with no separators and no unit (a banking app and TonPays\u2019 automatic approval take only that figure). TonPays\u2019 `final_amount` when it sent one, else the payable. The default bodies show it in <code> so it copies on tap. Provider metadata for display: it is never what Nexa settles or credits.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer for the card shown until the new one arrives, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_unconfirmed',
    description:
      'TonPays Telegram: TonPays’ answer to a card change was lost, so no card is shown (the previous one may have been retired). The customer may send the receipt of a transfer already made, check the status, or ask for a card again after a minute. Never says paid or failed. R10 B6: the amount is shown in RIAL (`{amountRial}`, required) with Toman beside it, as the R8 A2 card invoice and every other card screen of the attempt show it; `{payable}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the transfer must be: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Since R10 B6 the default text shows `{amountRial}` instead; this stays supplied for an override written for the earlier text.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R10 B6: the amount the customer was told to TRANSFER, in RIAL: on a card-transfer route (TonPays Telegram) TonPays’ exact figure for the card (`final_amount`, else what Nexa sent), the same figure the card invoice showed; on any other route the payment’s payable. Persian digits grouped by thousands (`۲٬۵۰۰٬۳۷۰`), no unit, which the body writes. Display only — never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R10 B6: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_missing',
    description:
      'TonPays Telegram: TonPays reported the invoice created but sent no card to transfer to, so it cannot be paid from here. Nothing is recorded as paid; starting again opens a new attempt.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_in_review',
    description:
      'TonPays Telegram, owner decision of 2026-10-01: TonPays acknowledged the customer’s receipt before the deadline and is reviewing it. Shows the payable and the end of the review window. It invites no new payment, no new receipt and no card change, and never says paid, failed or closed. R10 B6: the amount is shown in RIAL (`{amountRial}`, required) with Toman beside it — the figure the card invoice and its receipt-sent screen showed, not the payment’s payable when TonPays named an exact amount; `{payable}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the transfer must be: the payment’s own payable (principal plus any fee), from Nexa’s snapshot. Since R10 B6 the default text shows `{amountRial}` instead; this stays supplied for an override written for the earlier text.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R10 B6: the amount the customer was told to TRANSFER, in RIAL: on a card-transfer route (TonPays Telegram) TonPays’ exact figure for the card (`final_amount`, else what Nexa sent), the same figure the card invoice showed; on any other route the payment’s payable. Persian digits grouped by thousands (`۲٬۵۰۰٬۳۷۰`), no unit, which the body writes. Display only — never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R10 B6: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reviewUntil',
        type: 'DATETIME',
        description:
          'The end of TonPays’ review window: twenty-four hours from the acknowledgement, frozen.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_review_unresolved',
    description:
      'TonPays Telegram: the review window ended without a trustworthy answer from TonPays. The outcome is not confirmed yet and nothing has failed; the payment is being checked by the operator. It must tell the customer not to pay again, and never says failed or closed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. ' +
          'Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_receipt_button',
    description:
      'TonPays Telegram: the button that opens the receipt prompt for this payment. The receipt goes to TonPays, never to this installation’s manual review.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_change_card_button',
    description:
      'TonPays Telegram: the button that asks TonPays for another payee card. Drawn only while TonPays allows a change.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_card_check_button',
    description:
      'TonPays Telegram: reads the stored state of the attempt and brings the next TonPays inquiry forward; it never calls TonPays while Telegram waits.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_receipt_prompt',
    description:
      'TonPays Telegram: asks for ONE image of the transfer receipt (a photo, or an image in JPEG, PNG, WebP or GIF — no video or other document — at most ten megabytes), until the stated time. The next image the customer sends in this bot goes to TonPays for this payment.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'closesAt',
        type: 'DATETIME',
        description: 'When this receipt request stops accepting a photo.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_receipt_queued',
    description:
      'TonPays Telegram: the photo was taken and is being sent to TonPays; the payment message shows the result. Never says paid.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_receipt_photo_only',
    description:
      'TonPays Telegram: the customer sent something other than a photo or a JPEG, PNG, WebP or GIF image while a receipt was requested. Asks for the receipt as an image; nothing was stored or sent.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_receipt_too_large',
    description:
      'TonPays Telegram: the image is larger than ten megabytes. Asks for a smaller image; nothing was stored or sent.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_card_underpaid',
    description:
      'TonPays Telegram: the transfer was LESS than the invoice (`action_required_less`). Shows the remainder, the card to pay it to (tap-to-copy buttons under the message) and the deadline. The invoice is never shown as plain open, and nothing is settled until TonPays approves. v0.8.2 hotfix: the remainder is shown in RIAL (`{amountRial}`, required) with Toman beside it, and its copy button carries the rial digits, exactly as the R8 A2 card invoice does — a remainder shown and copied in Toman was typed into a banking app as rial, ten times too little. `{shortfall}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'shortfall',
        type: 'MONEY',
        description:
          'The amount still to be transferred, in Toman, as TonPays reported it (`remaining_amount`). TonPays’ figure for the next transfer — never what Nexa settles or credits. Since the v0.8.2 hotfix the default text shows `{amountRial}` instead; this stays supplied for an override written for the earlier text.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'v0.8.2 hotfix: the remainder still to be transferred, in RIAL: TonPays’ `remaining_amount` (Toman) times ten, in Latin digits grouped by thousands (`53,680`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits (`53680`). TonPays’ figure for the next transfer — display only, never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'v0.8.2 hotfix: the same remainder in TOMAN, Latin digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'The payee card TonPays named for this attempt, exactly as it sent it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'The card holder’s name TonPays sent, when it sent one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_underpaid_receipt_sent',
    description:
      'TonPays Telegram: the receipt for the REMAINDER was sent and TonPays has not answered yet. Nothing is approved by this message. v0.8.2 hotfix: the remainder, when TonPays reported one, is shown in RIAL with Toman beside it, as on the remainder screen.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'shortfall',
        type: 'MONEY',
        description:
          'The amount still to be transferred (`remaining_amount`), when TonPays reported one. TonPays’ figure — never what Nexa settles. Since the v0.8.2 hotfix the default text shows `{amountRial}` instead; this stays supplied for an override written for the earlier text.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'v0.8.2 hotfix: the remainder still to be transferred, in RIAL: TonPays’ `remaining_amount` (Toman) times ten, in Latin digits grouped by thousands (`53,680`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits (`53680`). TonPays’ figure for the next transfer — display only, never what Nexa settles, credits or refunds.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'v0.8.2 hotfix: the same remainder in TOMAN, Latin digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_underpaid_unavailable',
    description:
      'TonPays Telegram: TonPays reported an underpayment but its answer carried no usable remainder card or invoice, so the customer is told the details are not available yet and asked to check again. Nothing is approved.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_overpaid',
    description:
      'TonPays Telegram: the transfer was MORE than the invoice (`action_required_more`). Asks the customer to register the card the extra amount is to be returned to. Nothing is settled until TonPays approves, and the wallet is credited with the order principal only. R10 B6: the amount to be returned, when TonPays reported one, is shown in RIAL with Toman beside it, as every other card screen of the attempt shows an amount; `{refundAmount}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'refundAmount',
        type: 'MONEY',
        description:
          'The overpaid amount TonPays says it will return (`refund_amount`), when it reported one. TonPays’ figure — never credited to the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R10 B6: the overpaid amount TonPays says it will return (`refund_amount`, Toman) in RIAL — times ten — in Persian digits grouped by thousands, no unit, which the body writes. A line holding only it is dropped when TonPays reported none. TonPays’ figure — display only, never credited to the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R10 B6: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_overpaid_pending',
    description:
      'TonPays Telegram: the refund request for the overpayment is with TonPays (or TonPays reports it pending). The card is not shown. Nothing is approved by this message. R10 B6: the amount to be returned, when TonPays reported one, is shown in RIAL with Toman beside it, as every other card screen of the attempt shows an amount; `{refundAmount}` stays declared and supplied so an override written for the earlier text still renders.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'refundAmount',
        type: 'MONEY',
        description:
          'The overpaid amount TonPays says it will return (`refund_amount`), when it reported one. TonPays’ figure — never credited to the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R10 B6: the overpaid amount TonPays says it will return (`refund_amount`, Toman) in RIAL — times ten — in Persian digits grouped by thousands, no unit, which the body writes. A line holding only it is dropped when TonPays reported none. TonPays’ figure — display only, never credited to the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R10 B6: the same amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when the amount is not a whole toman.',
        required: false,
        repeatable: false,
      },
      {
        token: 'maskedCard',
        type: 'STRING',
        description:
          'The refund card as stored: the first six and last four digits, the rest hidden. The full number is never shown or stored.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_card_prompt',
    description:
      'TonPays Telegram: asks for the refund card number (first line) and the card holder’s name (second line) in ONE message. The reply is validated locally and never stored as typed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_card_invalid',
    description:
      'TonPays Telegram: the refund card text was not valid (not a 16-digit card number, or a holder name with anything but letters). Nothing was stored or sent; the customer is asked again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_refund_requested',
    description:
      'TonPays Telegram: the refund card was accepted locally and the request is queued for the gateway worker. Shows the card masked.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'maskedCard',
        type: 'STRING',
        description:
          'The refund card as stored: the first six and last four digits, the rest hidden. The full number is never shown or stored.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_not_allowed',
    description:
      'TonPays Telegram (`REFUND_NOT_ALLOWED`): TonPays does not allow a refund for this invoice.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_card_refused',
    description:
      'TonPays Telegram (`INVALID_REFUND_CARD`): TonPays did not accept the card number. The customer may register it again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_holder_refused',
    description:
      'TonPays Telegram (`INVALID_REFUND_HOLDER`): TonPays did not accept the card holder’s name. The customer may register it again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_already_open',
    description:
      'TonPays Telegram (`REFUND_ALREADY_OPEN`): a refund is already open for this invoice, so nothing more is sent.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_refund_unknown',
    description:
      'TonPays Telegram: the answer to the refund request was lost. It is never sent again automatically; the customer is told to check the status or contact support.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_confirm',
    description:
      'TonPays Telegram: the question before cancelling a PENDING invoice. Cancelling is final for that invoice.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_requested',
    description:
      'TonPays Telegram: the cancel request is with TonPays; the result replaces this message.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancelled',
    description:
      'TonPays Telegram: the invoice was cancelled at the customer’s request. No amount was recorded.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_not_allowed_processing',
    description:
      'TonPays Telegram (`CANCEL_NOT_ALLOWED_PROCESSING`): the invoice cannot be cancelled because TonPays is checking a receipt.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_not_allowed_less',
    description:
      'TonPays Telegram (`CANCEL_NOT_ALLOWED_NEED_ACTION_LESS`): the invoice cannot be cancelled because it was underpaid and the remainder is due.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_not_allowed_more',
    description:
      'TonPays Telegram (`CANCEL_NOT_ALLOWED_NEED_ACTION_MORE`): the invoice cannot be cancelled because it was overpaid and a refund card is due.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_not_pending',
    description:
      'TonPays Telegram (`NOT_PENDING`, `CANCEL_NOT_ALLOWED_*` with no better words): the invoice is no longer waiting for payment, so the request was not applied.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_unknown',
    description:
      'TonPays Telegram: the answer to the cancel request was lost. It is never sent again automatically.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_rate_limited',
    description:
      'R12 F3 (R11 A8 follow-up): the customer’s cancel was NOT processed because TonPays rate-limited it (a readable RATE_LIMIT_EXCEEDED, or Nexa’s own limiter held it past the customer window). Unlike `gateway_cancel_unknown` the provider’s answer is known: it did nothing. The invoice is not cancelled yet; the cancel button stays so the customer may ask again; do not pay again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (`paymentTrackingCode`). Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_rate_limited_closed',
    description:
      'R12 F3 lead review: `gateway_cancel_rate_limited` for an invoice whose cancel button is NOT on offer any more (its window closed, a receipt is on its way). The same facts — not processed, not cancelled, do not pay again, send the receipt if paid — WITHOUT the sentence that asks the customer to tap «❌ لغو فاکتور» again, which would point at a button that is not there.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (`paymentTrackingCode`). Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * Round 11 A8 (owner): a cancel whose answer was lost does not count as cancelled, so the
   * customer may ask again. When Nexa has since LEARNED that the invoice was cancelled (the
   * applied cancel, an inquiry that read `canceled`, or the payment failed as cancelled), a tap
   * on a cancel button still on screen is answered with this sentence — never with the generic
   * "closed" one, which does not say the cancel the customer asked for happened.
   */
  {
    key: 'bot.payment.gateway_cancel_already_cancelled',
    description:
      'TonPays Telegram: the customer tapped «❌ لغو فاکتور» on an invoice Nexa already knows was cancelled. Nothing is sent to the provider and nothing changes.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_buyer_pending',
    description:
      'TonPays Telegram (`BUYER_HAS_PENDING_INVOICE`): a new invoice could not be made because the customer already holds an open pending invoice that could not be cancelled here. A button opens that invoice when Nexa knows it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_buyer_processing',
    description:
      'TonPays Telegram (`BUYER_HAS_PROCESSING_INVOICE`): a new invoice could not be made because the customer’s open invoice is being checked by TonPays.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_buyer_less',
    description:
      'TonPays Telegram (`BUYER_HAS_NEED_ACTION_LESS`): a new invoice could not be made because the customer’s open invoice was underpaid and the remainder is due.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_buyer_more',
    description:
      'TonPays Telegram (`BUYER_HAS_NEED_ACTION_MORE`): a new invoice could not be made because the customer’s open invoice was overpaid and a refund card is due.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_rejected',
    description:
      'TonPays Telegram: TonPays rejected the payment and gave reasons (`reject_reasons`), shown to the customer as TonPays worded them after sanitising. Nothing was credited.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reasons',
        type: 'STRING',
        description:
          'The reasons TonPays gave for rejecting the payment (`reject_reasons`), sanitised and joined by line breaks. TonPays’ own words.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_receipt_empty',
    description:
      'TonPays Telegram (`EMPTY_RECEIPT`): the image reached TonPays empty. The customer is asked to send the receipt again; the card is shown again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the transfer must be: the payment’s own payable (principal plus any fee), from Nexa’s snapshot.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'The payee card TonPays named for this attempt, exactly as it sent it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'The card holder’s name TonPays sent, when it sent one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardGrouped',
        type: 'STRING',
        description:
          'R8 A2: the payee card as sixteen Latin digits in four groups of four (`5859 8318 8743 8546`), or exactly as TonPays sent it when it is not sixteen digits. The copy button carries the digits without spaces.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_card_receipt_invoice',
    description:
      'TonPays Telegram (`INVOICE_ID_MISMATCH`, `REMAINDER_INVOICE_MISSING`): TonPays could not match the receipt to the invoice it was sent for. The customer is told to check the status again.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'payable',
        type: 'MONEY',
        description:
          'What the transfer must be: the payment’s own payable (principal plus any fee), from Nexa’s snapshot.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardNumber',
        type: 'STRING',
        description: 'The payee card TonPays named for this attempt, exactly as it sent it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardName',
        type: 'STRING',
        description: 'The card holder’s name TonPays sent, when it sent one.',
        required: false,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description:
          'The end of the customer’s window to pay and send the receipt (Nexa’s seventy-minute deadline).',
        required: false,
        repeatable: false,
      },
      {
        token: 'reference',
        type: 'STRING',
        description:
          'The payment’s public tracking code (8 characters since PR-C), `paymentTrackingCode` of the payment. Optional: a line holding only it is dropped where no payment is in hand.',
        required: false,
        repeatable: false,
      },
      {
        token: 'amountRial',
        type: 'STRING',
        description:
          'R8 A2: the EXACT amount to transfer, in RIAL: TonPays’ `final_amount` (the payable in Toman when it named none) times ten, in Persian digits grouped by thousands (`۲۵۰٬۹۹۰`) and with no unit, which the body writes. The copy button carries the same figure as bare ASCII digits. Display only: never what Nexa settles, credits or refunds.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amountToman',
        type: 'STRING',
        description:
          'R8 A2: the same exact amount in TOMAN, Persian digits grouped by thousands, no unit. A line holding only it is dropped when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'cardGrouped',
        type: 'STRING',
        description:
          'R8 A2: the payee card as sixteen Latin digits in four groups of four (`5859 8318 8743 8546`), or exactly as TonPays sent it when it is not sixteen digits. The copy button carries the digits without spaces.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresTime',
        type: 'TIME',
        description:
          'R8 A2: the time of day of the customer’s deadline to pay and send the receipt (Nexa’s seventy-minute deadline), in the tenant’s zone (`11:10`).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.payment.gateway_cancel_button',
    description:
      'TonPays Telegram: the button that asks to cancel a pending invoice (a confirmation follows). Drawn only while the invoice is pending.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_cancel_confirm_button',
    description:
      'TonPays Telegram: the button that confirms cancelling the invoice; it records a request the gateway worker sends.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_remainder_receipt_button',
    description:
      'TonPays Telegram: the button that opens the receipt prompt for the REMAINDER of an underpaid invoice. The receipt goes to TonPays, never to this installation’s manual review.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_refund_card_button',
    description:
      'TonPays Telegram: the button that asks for the refund card of an overpaid invoice.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_open_invoice_button',
    description:
      'TonPays Telegram: opens the customer’s other open invoice that stopped a new one from being made.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.gateway_receipt_already_sent',
    description:
      'TonPays Telegram: the customer sent the very photo already sent for this payment, and that earlier submission has ended (refused, given up, or answered). Nothing new was queued; asks for a different photo if they have one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.summary',
    description:
      'The wallet screen: the customer’s account summary. Every figure is read on render ' +
      'from rows: the Telegram id and names from the customer row, the balance from the ' +
      'ledger, the counts from services, payments and referrals, the group from the ' +
      'reseller standing. The phone line is one of `bot.wallet.phone_verified`, ' +
      '`bot.wallet.phone_admin_verified`, `bot.wallet.phone_not_accepted` or ' +
      '`bot.wallet.phone_missing`, read from the customer row; the number itself is never ' +
      'shown. TELEGRAM_HTML since R4 A3, so ' +
      'the Telegram id is in <code> and copies on tap; every value is HTML-escaped.',
    format: 'TELEGRAM_HTML',
    placeholders: [
      {
        token: 'telegramId',
        type: 'STRING',
        description: 'The customer’s numeric Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'displayName',
        type: 'STRING',
        description: 'First and last name, else username, else the Telegram id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'phoneState',
        type: 'STRING',
        description:
          'The rendered phone line: one of the four `bot.wallet.phone_*` templates, never the number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'registeredAt',
        type: 'DATETIME',
        description: 'When the customer first arrived.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The wallet balance.',
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceCount',
        type: 'NUMBER',
        description: 'Services ever created for the customer.',
        required: true,
        repeatable: false,
      },
      {
        token: 'paidInvoiceCount',
        type: 'NUMBER',
        description: 'CONFIRMED payments of the customer.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referralCount',
        type: 'NUMBER',
        description: 'Customers attributed to this one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'customerGroup',
        type: 'STRING',
        description: 'Rendered `bot.wallet.group_customer` or `bot.wallet.group_reseller`.',
        required: true,
        repeatable: false,
      },
      /*
       * Owner spec §3: the moment the screen was RENDERED — never the registration or the
       * last activity — in the tenant's zone and calendar. OPTIONAL, so an override saved
       * before these existed stays valid and simply does not show them.
       */
      {
        token: 'nowDate',
        type: 'DATE',
        description: 'Today, in the tenant’s zone and calendar, when the screen was drawn.',
        required: false,
        repeatable: false,
      },
      {
        token: 'nowTime',
        type: 'TIME',
        description: 'The time of day, in the tenant’s zone, when the screen was drawn.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.phone_missing',
    description: 'The phone line when the customer has shared no number and is not exempt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.phone_verified',
    description: 'The phone line when the customer verified their own number. Never shows it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.phone_admin_verified',
    description: 'The phone line when an operator exempted the customer from phone verification.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.phone_not_accepted',
    description:
      'The phone line when the customer shared a number the installation does not accept (a non-Iranian number while only +98 is allowed).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.group_customer',
    description: 'The group label for an ordinary customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.group_reseller',
    description: 'The group label for an ACTIVE reseller.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.copy_id_button',
    description:
      'R4 A3: the CopyTextButton on the account summary that copies the customer\u2019s ' +
      'numeric Telegram id. No callback data; nothing reaches the server.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_amount_prompt',
    description:
      'Asks for the top-up amount. Opens a bounded capture (10 minutes, this customer, ' +
      'this purpose); the bounds are the installation’s settings and are shown only when ' +
      'set. Digits may be Latin, Persian or Arabic-Indic.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minimum',
        type: 'MONEY',
        description: '`wallet.topup.minimum`, when above zero.',
        required: false,
        repeatable: false,
      },
      {
        token: 'maximum',
        type: 'MONEY',
        description: '`wallet.topup.maximum`, when above zero.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_amount_invalid',
    description: 'The typed text is not a positive whole amount.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_below_minimum',
    description: 'The amount is below `wallet.topup.minimum`.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minimum',
        type: 'MONEY',
        description: 'The minimum.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_above_maximum',
    description: 'The amount is above `wallet.topup.maximum`.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'maximum',
        type: 'MONEY',
        description: 'The maximum.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_method_prompt',
    description:
      'Choose the payment route. The one prompt of both payment-method selectors: a wallet top-up (one button per route that is ACTIVE, allows wallet top-up, and admits this customer and this amount) and an order, opened by `bot.payment.manual_button` (one button per route offered for the purchase).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_method_button',
    description: 'A route button with no gift.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The route’s display name, or the product’s name for it.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_method_gift_button',
    description: 'A route button whose `topup_cashback_percent` is above zero.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'name',
        type: 'STRING',
        description: 'The route’s name.',
        required: true,
        repeatable: false,
      },
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'The gift, in whole percent.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.topup_close_button',
    description:
      'Closes a route list: the top-up list and its capture, or an order’s selector, which returns to the screen it was opened from. Creates no payment.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_closed',
    description: 'The list was closed; nothing was requested.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_none_available',
    description: 'No route admits this customer and amount right now.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.wallet.topup_expired',
    description: 'The capture behind the tapped button has expired or was superseded.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.list',
    description: 'The “my services” screen over the buttons: one button per service on this page.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'page',
        type: 'NUMBER',
        description: 'This page, from 1.',
        required: true,
        repeatable: false,
      },
      {
        token: 'pages',
        type: 'NUMBER',
        description: 'How many pages there are.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'NUMBER',
        description: 'How many services the customer has.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.list_item_button',
    description:
      'One service’s button: its real username on the panel, after the marker of its status. ' +
      'Batch 01 item 3: the marker and the button’s colour are DERIVED from the service’s ' +
      'state, deadline and read usage (`serviceDisplayStatus`), never chosen by hand.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'marker',
        type: 'STRING',
        description:
          'The Appearance marker of the service’s shown status — `{icon:active}` while it ' +
          'serves, `{icon:inactive}` once its time or traffic is over or it is switched off.',
        required: false,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: 'The service’s username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.search_label_button',
    description: 'The search row’s label button; opens the search like its neighbour.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.search_button',
    description: 'Opens the username search capture.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.page_button',
    description: 'The page indicator between the arrows; a tap re-renders the page.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'page',
        type: 'NUMBER',
        description: 'This page.',
        required: true,
        repeatable: false,
      },
      {
        token: 'pages',
        type: 'NUMBER',
        description: 'All pages.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.prev_page_button',
    description: 'Previous page.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.next_page_button',
    description: 'Next page.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.back_to_menu_button',
    description: 'Back to the main menu from the list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.search_prompt',
    description:
      'Asks for the username to search. Opens a bounded capture; matches are a prefix of the customer’s OWN services’ usernames.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.search_results',
    description: 'The heading over search results.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'query',
        type: 'STRING',
        description: 'The canonicalised search text.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.search_none',
    description: 'No service of the customer’s matches.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.search_invalid',
    description: 'The search text is empty or too long.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.card',
    description:
      'The service management card. Status is a localised `bot.service.state_*`. Used and ' +
      'remaining traffic are STRINGS rendered by the composer from `bot.service.traffic_*` ' +
      'keys, because an unread figure is a WORD, never 0 — `usage_synced_at IS NULL` renders ' +
      '`bot.service.traffic_unknown`. The expiry line drops when the service has no expiry ' +
      'and `bot.service.no_expiry` takes its place. Last seen is a word unless a provider ' +
      'proved a time or proved never. The rotate hint is drawn only when the rotate button ' +
      'is offered.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'status',
        type: 'STRING',
        description: 'Rendered `bot.service.state_*`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceLocation',
        type: 'STRING',
        description: 'The product’s service-location label, when configured.',
        required: false,
        repeatable: false,
      },
      {
        token: 'productName',
        type: 'STRING',
        description: 'The product, frozen on the order.',
        required: true,
        repeatable: false,
      },
      {
        token: 'trafficBytes',
        type: 'TRAFFIC_LIMIT',
        description: 'The allowance; 0 is unlimited.',
        required: true,
        repeatable: false,
      },
      {
        token: 'usedTraffic',
        type: 'STRING',
        description: 'Rendered `bot.service.traffic_value` or `bot.service.traffic_unknown`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'remainingTraffic',
        type: 'STRING',
        description:
          'Rendered `bot.service.remaining_value`, `bot.service.remaining_unlimited` or `bot.service.traffic_unknown`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'The expiry, in the tenant’s calendar; absent when unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'remainingDays',
        // A NUMBER, not DURATION_DAYS: that type renders 0 as «نامحدود», and a service
        // with no days left is the opposite of unlimited. The unit is in the body.
        type: 'NUMBER',
        description: 'Whole days left, floored at 0; absent when unlimited.',
        required: false,
        repeatable: false,
      },
      {
        token: 'noExpiry',
        type: 'STRING',
        description: 'Rendered `bot.service.no_expiry`, only when the service has no expiry.',
        required: false,
        repeatable: false,
      },
      {
        token: 'lastSeen',
        type: 'STRING',
        description: 'Rendered `bot.service.last_seen_*`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'note',
        type: 'STRING',
        description: 'The customer’s own note, when set.',
        required: false,
        repeatable: false,
      },
      {
        token: 'rotateHint',
        type: 'STRING',
        description: 'Rendered `bot.service.rotate_hint`, only when rotation is offered.',
        required: false,
        repeatable: false,
      },
      {
        token: 'locationRemaining',
        type: 'STRING',
        description:
          'Rendered `bot.service.location_remaining`, only when location change is enabled for ' +
          'the service and a limit is set (R11 B4).',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.state_pending_provision',
    description: 'Status line for PENDING_PROVISION.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_active',
    description: 'Status line for ACTIVE.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_suspended',
    description: 'Status line for SUSPENDED.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_expired',
    description:
      'Status line for a service whose time is over: EXPIRED, or ACTIVE/SUSPENDED past its ' +
      'deadline before the expiry sweep has run (Batch 01 item 3). Red.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_exhausted',
    description:
      'Batch 01 item 3: status line for a service whose READ usage has reached its finite ' +
      'traffic allowance while its time is not over — whatever the state still says. Red.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_terminated',
    description: 'Status line for TERMINATED.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.state_unreconciled',
    description:
      'Status line for UNRECONCILED: the panel’s answer was lost and a read decides first.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.traffic_value',
    description: 'A traffic figure in a unit, through the one formatter.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'bytes',
        type: 'BYTES',
        description: 'The figure.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.traffic_unknown',
    description: 'Usage has never been read from the panel. A word, never 0.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.remaining_value',
    description: 'Remaining traffic and its share of the allowance.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'bytes',
        type: 'BYTES',
        description: 'Remaining, floored at zero.',
        required: true,
        repeatable: false,
      },
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'Remaining as a whole percent of the allowance.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.remaining_unlimited',
    description: 'Remaining traffic on an unlimited plan.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.no_expiry',
    description: 'The expiry line for a service with no time limit.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.last_seen_at',
    description: 'Last connection, when a provider proved a time.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'The time.',
        required: true,
        repeatable: false,
      },
      {
        token: 'connectionAge',
        type: 'STRING',
        description: 'The localized age of this recorded connection.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.last_seen_never',
    description: 'The provider proved the account has never connected.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.last_seen_unavailable',
    description: 'The provider does not supply the field. Never says “never connected”.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.rotate_hint',
    description:
      'The hint under the card, drawn only when the rotate button is. Must not say or imply that the old link stops working or that other people lose access: that is not proven on any panel (OQ-RP-07).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refresh_button',
    description: 'Queues a usage read on the panel for this service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.link_button',
    description: 'Re-sends the current subscription link. Never regenerates it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_button',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_screen',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'details',
        type: 'STRING',
        description: 'Inherited restrictions, cooldowns and save notices',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.blocks_unavailable',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_busy',
    description: 'Restriction requests are temporarily at capacity. The customer can retry.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_changed',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'details',
        type: 'STRING',
        description: 'Inherited restrictions, cooldowns and save notices',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.blocks_discard_locked',
    description: 'Remove only locked changes from the pending restriction selection.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_inherited',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      { token: 'name', type: 'STRING', description: 'name', required: true, repeatable: false },
    ],
  },
  {
    key: 'bot.service.blocks_blocked',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      { token: 'name', type: 'STRING', description: 'name', required: true, repeatable: false },
    ],
  },
  {
    key: 'bot.service.blocks_allowed',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      { token: 'name', type: 'STRING', description: 'name', required: true, repeatable: false },
    ],
  },
  {
    key: 'bot.service.blocks_cooldown',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      { token: 'name', type: 'STRING', description: 'name', required: true, repeatable: false },
      {
        token: 'seconds',
        type: 'STRING',
        description: 'seconds',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.blocks_save',
    description: 'Save the pending application restriction selection.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'count',
        type: 'STRING',
        description: 'Pending change count',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.blocks_cancel',
    description: 'Discard the pending application restriction selection.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_back',
    description: 'Return to the service card from application restrictions.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_back_alert',
    description: 'Prompt a customer to save or cancel before leaving application restrictions.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_cooldown_alert',
    description: 'Show the remaining time before a category can be changed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'duration',
        type: 'STRING',
        description: 'Remaining cooldown in hours and minutes',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.blocks_inherited_alert',
    description: 'Explain why an administrator-enforced restriction cannot be changed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_refresh',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_previous',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.blocks_next',
    description: 'Application access restrictions for a service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.note_button',
    description: 'Opens the note capture.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.back_to_list_button',
    description: 'Back to the service list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refresh_requested',
    description: 'The read is queued; the outcome arrives as its own message.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refresh_too_soon',
    description: 'A read landed within the minimum interval; nothing new is queued.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.note_prompt',
    description: 'Asks for the note. Opens a bounded capture naming the service.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The length bound.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.note_saved',
    description: 'The note was stored on the customer’s own service.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.note_cleared',
    description: 'The note was removed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.note_invalid',
    description: 'The text is empty after trimming, or over the bound.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The length bound.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.renew_choose',
    description: 'The renewal screen for eligible renewal categories and plans.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.renew_option_button',
    description: 'The renewal itself: the product re-priced at its current terms.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'Its current price.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.renew_unavailable',
    description: 'Nothing to renew with: the product was withdrawn or unpriced.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.renew_no_plan',
    description:
      'An imported service’s renewal: its panel sells no plan it can renew from right now.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.screen',
    description:
      'RETIRED (R1): the single referral screen, which put the invite and the customer’s ' +
      'own figures in one message — so forwarding the invite forwarded the figures too. ' +
      'Replaced by `bot.referral.invite_card` (forwardable, no figures) and ' +
      '`bot.referral.dashboard` (the figures and the buttons). Nothing renders it; it ' +
      'stays declared so a stored override keeps parsing.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'commissionPercent',
        type: 'NUMBER',
        description: 'The purchase commission, whole percent.',
        required: true,
        repeatable: true,
      },
      {
        token: 'referralLink',
        type: 'STRING',
        description: 'The customer’s personal invite link.',
        required: true,
        repeatable: false,
      },
      {
        token: 'giftBlock',
        type: 'STRING',
        description: 'Rendered `bot.referral.gift_block`, when the signup gift is on.',
        required: false,
        repeatable: false,
      },
      {
        token: 'referralCount',
        type: 'NUMBER',
        description: 'Customers attributed to this one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredPurchaseCount',
        type: 'NUMBER',
        description: 'Delivered orders of those customers.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredPurchaseTotal',
        type: 'MONEY',
        description: 'The sum of those orders.',
        required: true,
        repeatable: false,
      },
      {
        token: 'commissionReceivedTotal',
        type: 'MONEY',
        description: 'Commission credited, net of reversals.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.gift_block',
    description: 'The signup-gift terms as configured: the total and the two shares.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'total',
        type: 'MONEY',
        description: '`referral.signup_gift.total`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referrerPercent',
        type: 'NUMBER',
        description: '`referral.signup_gift.referrer_percent`.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredPercent',
        type: 'NUMBER',
        description: '`referral.signup_gift.referred_percent`.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.share_button',
    description: 'Opens Telegram’s share sheet with the invite link. A URL button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.gift_button',
    description:
      'Claims every unclaimed signup-gift share owed to this customer. Drawn only when the flag is on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.gift_claimed',
    description: 'What was credited by this claim, in total.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The sum credited now.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.gift_nothing',
    description: 'Nothing is claimable: no attribution, or every share already claimed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.gift_disabled',
    description: 'The signup gift is off or its terms are incomplete.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R10 D5 (b): the referral-gift guard. Neither is sent on its own initiative: the first is
   * a line of the dashboard the customer opened, the second answers the claim button.
   */
  {
    key: 'bot.referral.gift_after_purchase',
    description:
      'R10 D5: a line under the membership-gift terms on the referral dashboard while the ' +
      'guard holds the gift until the referred customer’s first paid, delivered purchase.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.gift_daily_cap',
    description:
      'R10 D5: the answer to the claim button when the referrer’s daily cap left a share ' +
      'unpaid. The share is not lost; it can be claimed on a later day.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * R1: the referral program in exactly two messages. The first is the one a customer
   * forwards to a friend — the banner, the introduction and the link — and carries NO
   * figure about the customer. The second is theirs alone: the terms, the figures and the
   * buttons. Every figure is the one `ReferralSignupGiftService.stats` and
   * `ReferralProgram.terms` already compute; nothing here is a second calculation.
   */
  {
    key: 'bot.referral.invite_card',
    description:
      'The forwardable invite: the program’s introduction and the customer’s personal ' +
      'link. Sent as the referral banner’s caption when there is a banner and it fits, ' +
      'else as text. Never carries a figure about the customer, because it is the ' +
      'message they forward; the commission percent is the program’s term, not theirs.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'commissionPercent',
        type: 'NUMBER',
        description: 'The purchase commission, whole percent — a term of the program.',
        required: false,
        repeatable: true,
      },
      {
        token: 'referralLink',
        type: 'STRING',
        description: 'The customer’s personal invite link.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.dashboard',
    description:
      'The customer’s own referral figures, under the invite: the membership-gift terms ' +
      '(absent while the gift is off), the purchase commission and its scope, the minimum ' +
      'order that earns one, how many joined through them, their delivered purchases and ' +
      'total, and the commission received net of reversals. Carries the share, claim-gift ' +
      'and back buttons.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'commissionPercent',
        type: 'NUMBER',
        description: 'The purchase commission, whole percent.',
        required: true,
        repeatable: true,
      },
      {
        token: 'commissionScope',
        type: 'STRING',
        description:
          'Rendered `bot.referral.scope_first_order` or `bot.referral.scope_every_order`.',
        required: false,
        repeatable: false,
      },
      {
        token: 'minimumOrder',
        type: 'MONEY',
        description: 'The smallest order that earns a commission; absent when there is none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'giftBlock',
        type: 'STRING',
        description: 'Rendered `bot.referral.gift_block`, when the signup gift is on.',
        required: false,
        repeatable: false,
      },
      {
        token: 'referralCount',
        type: 'NUMBER',
        description: 'Customers attributed to this one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredPurchaseCount',
        type: 'NUMBER',
        description: 'Delivered orders of those customers.',
        required: true,
        repeatable: false,
      },
      {
        token: 'referredPurchaseTotal',
        type: 'MONEY',
        description: 'The sum of those orders.',
        required: true,
        repeatable: false,
      },
      {
        token: 'commissionReceivedTotal',
        type: 'MONEY',
        description: 'Commission credited, net of reversals.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.referral.scope_first_order',
    description: 'The commission scope when only a referred customer’s first order earns one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.referral.scope_every_order',
    description: 'The commission scope when every order of a referred customer earns one.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_button',
    description:
      "WP19: the button on a customer's service that starts a refund request. Drawn only while customer_refund_requests is on and the service is eligible.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_ask',
    description:
      'WP19: the screen a refund-request tap opens. Names the service and says an administrator decides the amount, that the service is deleted if approved, that the money goes to the Nexa wallet, and that the payment gateway fee is not refundable. Nothing is recorded by this screen.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The service username.',
        required: true,
        repeatable: false,
      },
      {
        token: 'product',
        type: 'STRING',
        description: 'The product the service was bought as.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.refund_request_confirm_button',
    description: 'WP19: the button that confirms a refund request and asks for the reason.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_reason_prompt',
    description: 'WP19: asks the customer for the reason of their refund request (owner wording).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_reason_invalid',
    description: 'WP19: the reason the customer typed is outside the bound. The window stays open.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'min',
        type: 'NUMBER',
        description: 'The shortest reason accepted, in characters.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest reason accepted, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.refund_request_registered',
    description:
      'WP19: the request is on record. The interactive reply to the reason message, and the notification-lane fallback when that reply is lost. Says no money has moved and nothing was deleted yet.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_approved',
    description:
      'WP19: the request completed — the service was deleted and the approved amount credited to the wallet. Sent only after both happened. Both values are read from the request row at send time.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount credited to the wallet.',
        required: false,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The deleted service username.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.refund_request_rejected',
    description:
      "WP19: an administrator refused the request. Carries the administrator's mandatory reason, read from the request row at send time. Nothing was deleted and no money moved.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reason',
        type: 'STRING',
        description: 'Why the request was refused, as the administrator typed it.',
        required: false,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The service username.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.refund_request_unavailable',
    description:
      'WP19: a refund request cannot be filed for this service now — one sentence for every reason.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.refund_request_pending',
    description: 'WP19: a refund request for this service is already being reviewed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Round 10, D1: «تمدید خودکار» on a customer's service screen. The switch ON asks first and
   * names the amount; only its confirm button records the consent. The switch OFF acts at once.
   */
  {
    key: 'bot.service.auto_renew_enable_button',
    description:
      'Round 10, D1: the button on a service screen that starts switching automatic renewal ON. ' +
      'Drawn only while the feature is on and the service can be renewed automatically; it ' +
      'asks first and records nothing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.auto_renew_disable_button',
    description:
      'Round 10, D1: the button on a service screen that switches automatic renewal OFF, drawn ' +
      'while it is on for this service. Acts at once.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.auto_renew_ask',
    description:
      'Round 10, D1: asks the customer to confirm automatic renewal for one service, naming the ' +
      'renewal total quoted now (the most it will ever charge) and how long before the deadline ' +
      'it runs. Records nothing; only its confirm button does.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'MONEY',
        description: 'The renewal total quoted now, through the ordinary renewal pricing.',
        required: true,
        repeatable: true,
      },
      {
        token: 'leadHours',
        type: 'NUMBER',
        description: 'How many hours before the deadline the renewal is attempted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.auto_renew_confirm_button',
    description: 'Round 10, D1: the confirm button of the automatic-renewal question.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.auto_renew_enabled',
    description:
      'Round 10, D1: the line on the service screen once automatic renewal was switched on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.auto_renew_disabled',
    description:
      'Round 10, D1: the line on the service screen once automatic renewal was switched off.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.auto_renew_unavailable',
    description:
      'Round 10, D1: the one answer when automatic renewal cannot be switched on for this ' +
      'service now — the feature is off, the service is imported or has no deadline, or it ' +
      'cannot be renewed. Nothing was recorded.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * Package F: a customer hands a service to another customer of the tenant
   * (`docs/package-f-service-transfer-audit.md`). The button, the prompt, the confirmation
   * button, the success sentence and the recipient's heading are the brief's own words.
   */
  {
    key: 'bot.service.transfer_button',
    description:
      "Package F: the button on a customer's service detail that starts a transfer. Drawn only while the service is transferable; the confirmation decides again.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_prompt',
    description:
      "Package F: asks for the numeric Telegram id of the customer the service is to be handed to (the brief's wording). The next message is read as that id and moves nothing.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_confirm',
    description:
      "Package F: the confirmation screen. Names the service, its location and what is left of it, and the recipient's numeric id and, when Telegram gave one, their name or username. Says the service leaves the sender's list and their note is cleared. Nothing is moved by this screen.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: false,
      },
      {
        token: 'location',
        type: 'STRING',
        description:
          'The service location label, as the service card shows it. Absent when none is recorded.',
        required: false,
        repeatable: false,
      },
      {
        token: 'remainingTraffic',
        type: 'STRING',
        description:
          'What is left of the allowance, rendered as the service card renders it: a figure with its percentage, unlimited, or not yet read from the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the service ends. Absent for a service with no expiry.',
        required: false,
        repeatable: false,
      },
      {
        token: 'remainingDays',
        type: 'NUMBER',
        description:
          'Whole days left until expiresAt, rounded up, never below zero. Absent with expiresAt.',
        required: false,
        repeatable: false,
      },
      {
        token: 'noExpiry',
        type: 'STRING',
        description:
          'The no-expiry line, rendered, for a service with no expiry; absent otherwise.',
        required: false,
        repeatable: false,
      },
      {
        token: 'recipientId',
        type: 'STRING',
        description: 'The numeric Telegram id of the recipient, as typed and resolved.',
        required: true,
        repeatable: false,
      },
      {
        token: 'recipientName',
        type: 'STRING',
        description:
          "The recipient's name and @username as Telegram last gave them. Absent when Telegram gave neither.",
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.transfer_confirm_button',
    description:
      "Package F: the only button that transfers a service. Carries the service and the recipient's id; the transfer reads both again.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_done',
    description:
      "Package F: the service now belongs to the recipient (the brief's wording). Also the answer to a repeated confirmation of the same transfer.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_received',
    description:
      "Package F: the recipient's notification. A service was handed to them; the values are read at send time from the transfer row and the service, and the one button opens that service.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The account name on the panel, which is what the customer sees.',
        required: true,
        repeatable: false,
      },
      {
        token: 'location',
        type: 'STRING',
        description:
          'The service location label, as the service card shows it. Absent when none is recorded.',
        required: false,
        repeatable: false,
      },
      {
        token: 'remainingTraffic',
        type: 'STRING',
        description:
          'What is left of the allowance, rendered as the service card renders it: a figure with its percentage, unlimited, or not yet read from the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the service ends. Absent for a service with no expiry.',
        required: false,
        repeatable: false,
      },
      {
        token: 'remainingDays',
        type: 'NUMBER',
        description:
          'Whole days left until expiresAt, rounded up, never below zero. Absent with expiresAt.',
        required: false,
        repeatable: false,
      },
      {
        token: 'noExpiry',
        type: 'STRING',
        description:
          'The no-expiry line, rendered, for a service with no expiry; absent otherwise.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.transfer_details_button',
    description:
      "Package F: the one button on the recipient's notification. Opens the service through the ordinary ownership check of whoever taps it.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_recipient_invalid',
    description:
      'Package F: the typed text is not a numeric Telegram id. The window is opened again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_recipient_unavailable',
    description:
      'Package F: no customer of this bot has that id, or that customer cannot receive a service. ONE sentence for both, so a refusal does not say which accounts an operator has blocked. The window is opened again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_recipient_self',
    description: "Package F: the id typed is the sender's own. The window is opened again.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.service.transfer_unavailable',
    description:
      'Package F: this service cannot be transferred now. One sentence for every reason: its state, an undelivered link, a pending payment, request or operation, or a trial.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_card',
    description:
      "WP19: the review card an administrator receives for a customer's refund request. Facts only; the customer's reason is quoted as they typed it.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'requestId',
        type: 'STRING',
        description: 'The request id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'requestedAt',
        type: 'DATETIME',
        description: 'When the customer filed it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'telegramId',
        type: 'STRING',
        description: "The customer's numeric Telegram id.",
        required: true,
        repeatable: false,
      },
      {
        token: 'username',
        type: 'STRING',
        description: "The customer's Telegram username, or a dash.",
        required: true,
        repeatable: false,
      },
      {
        token: 'displayName',
        type: 'STRING',
        description: "The customer's Telegram display name, or a dash.",
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceId',
        type: 'STRING',
        description: 'The service id.',
        required: true,
        repeatable: false,
      },
      {
        token: 'serviceUsername',
        type: 'STRING',
        description: 'The service username on the panel.',
        required: true,
        repeatable: false,
      },
      {
        token: 'product',
        type: 'STRING',
        description: 'The product title.',
        required: true,
        repeatable: false,
      },
      {
        token: 'state',
        type: 'STRING',
        description: 'The service state.',
        required: true,
        repeatable: false,
      },
      {
        token: 'expiresAt',
        type: 'DATETIME',
        description: 'When the service expires; the line is dropped for a service with no expiry.',
        required: false,
        repeatable: false,
      },
      {
        token: 'usedTraffic',
        type: 'BYTES',
        description: 'Traffic used so far.',
        required: true,
        repeatable: false,
      },
      {
        token: 'trafficLimit',
        type: 'TRAFFIC_LIMIT',
        description: 'The traffic allowance.',
        required: true,
        repeatable: false,
      },
      {
        token: 'principal',
        type: 'MONEY',
        description: 'The original purchase principal (the gateway fee excluded).',
        required: true,
        repeatable: false,
      },
      {
        token: 'remaining',
        type: 'MONEY',
        description: 'What of that principal is still refundable.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: "The customer's reason.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_approve_button',
    description: 'WP19: approve a refund request (opens the amount prompt; decides nothing).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_reject_button',
    description: 'WP19: reject a refund request (opens the reason prompt; decides nothing).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_user_button',
    description: 'WP19: open the customer from a refund-request card. Read-only navigation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_service_button',
    description: 'WP19: open the service from a refund-request card. Read-only navigation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_amount_prompt',
    description:
      'WP19: asks the administrator for the amount to return (owner wording), with the remaining refundable principal.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'MONEY',
        description: 'What is still refundable from the source payment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the prompt waits.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_amount_invalid',
    description:
      'WP19: the typed amount is not a positive whole number, or is more than is refundable.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'remaining',
        type: 'MONEY',
        description: 'What is still refundable.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_confirm',
    description:
      'WP19: the one destructive confirmation before an approval executes. Names the amount, the customer, the service, that the service is deleted, that the money goes to the wallet, and that the gateway fee is not refunded.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount to return.',
        required: true,
        repeatable: false,
      },
      {
        token: 'customer',
        type: 'STRING',
        description: 'The customer.',
        required: true,
        repeatable: false,
      },
      {
        token: 'service',
        type: 'STRING',
        description: 'The service username.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_confirm_button',
    description: 'WP19: executes an approved refund request.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_cancel_button',
    description: 'WP19: abandons an approval or a rejection in progress; nothing is decided.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_cancelled',
    description: 'WP19: the administrator abandoned the decision; the request is still open.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_executing',
    description:
      'WP19: the approval committed. Says deletion has started and the credit follows a successful deletion — never that money was already returned.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The approved amount.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_reject_prompt',
    description: 'WP19: asks for the mandatory rejection reason, which the customer is told.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'minutes',
        type: 'NUMBER',
        description: 'How long the prompt waits.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_reject_invalid',
    description: 'WP19: the rejection reason is empty or too long.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest reason accepted.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.admin.refund_request_rejected',
    description: 'WP19: the rejection committed and the customer is told.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_closed',
    description:
      'WP19: the request is no longer open — another administrator decided it, or it already finished.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_not_executable',
    description:
      'WP19: the approval could not execute — the service can no longer be deleted, or the source payment cannot be refunded. Nothing moved.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.admin.refund_request_expired',
    description:
      'WP19: the prompt window closed before the administrator answered; nothing was decided.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  /*
   * WP-A7 — the support ticket system (`docs/wp-a7-tickets-audit.md`). The customer's
   * flow in the bot, the reply notification the lane renders from the message row, the
   * five default categories, and the two notifications support receives.
   */
  {
    key: 'bot.command.tickets',
    description:
      'WP-A7: the one-line description Telegram shows beside /tickets in its command menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- Round N close: the promotional opt-out (docs/round-n-close-audit.md §D) -------------
  {
    key: 'bot.command.stop',
    description:
      'Round N close: the one-line description Telegram shows beside /stop, the promotional opt-out.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.marketing.opted_out',
    description:
      'Round N close: answers /stop. The customer will receive no promotional broadcast; notices ' +
      'about their own payments, services and tickets still arrive. Carries the opt-in button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.marketing.opted_in',
    description:
      'Round N close: answers the opt-in button. The customer receives promotional broadcasts again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.marketing.opt_out_button',
    description:
      'Round N close: the button on the support screen that opts the customer out of promotional ' +
      'broadcasts (the same as /stop).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.marketing.unavailable',
    description:
      'Spec §9: answers /stop, or an old opt-out / opt-in button, while the installation does ' +
      'not let customers stop promotional messages (the customer_marketing_opt_out flag is ' +
      'off). Says the preference cannot be changed here; nothing is changed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.marketing.opt_in_button',
    description:
      'Round N close: the button, on the opted-out reply and on the support screen, that opts the ' +
      'customer back into promotional broadcasts.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- R11 B7: phone verification by the customer's own Telegram contact ------------------
  {
    key: 'bot.phone.verify_button',
    description:
      'R11 B7: the inline button «تأیید شماره تلفن», which opens the contact prompt. NEXA v095 ' +
      'PR-4 F took it off the account screen and C off the payment screens (a route that needs ' +
      'a verified number asks for it when chosen); it stays only so a button already in a chat ' +
      'still opens the prompt.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.prompt',
    description:
      'R11 B7: asks the customer to share their OWN number with the button under the chat ' +
      '(Telegram\u2019s contact button). Says only their own number is accepted and that the ' +
      'other button goes back to the main menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.share_button',
    description:
      'R11 B7: the reply-keyboard button that shares the customer\u2019s own contact; reads ' +
      'exactly «📞 Share Contact» (NEXA v095 PR-4 F, owner wording). Drawn from the shared ' +
      'catalogue (like the management panel\u2019s button), so an override does not change it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.cancel_button',
    description:
      'R11 B7: the reply-keyboard button under the contact button that leaves the verification ' +
      'and brings back the main menu. Drawn from the shared catalogue and matched by its text, so ' +
      'an override does not change it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.verified',
    description:
      'R11 B7: the customer\u2019s own number was verified (or verified again). Shows only its ' +
      'last four digits. Brings back the main menu.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'phone',
        type: 'STRING',
        description: 'The verified number, masked to its last four digits (…4567).',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.phone.not_own',
    description:
      'R11 B7: the shared contact is not the customer\u2019s own number — another person\u2019s ' +
      'contact, or a forwarded one. Nothing was stored; asks them to use the contact button.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.invalid',
    description:
      'R11 B7: the shared number cannot be stored (it has no country code or is not a phone ' +
      'number). Nothing was stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.unavailable',
    description:
      'R11 B7: phone verification is switched off in this bot (the phone_verification feature ' +
      'is off). Nothing was stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.cancelled',
    description:
      'R11 B7: the customer left the phone verification; nothing was stored. Brings back the ' +
      'main menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.payment.phone_required',
    description:
      'R11 B7: the payment method the customer chose is only for customers with a verified ' +
      'phone number. Nothing was charged. Retired by NEXA v095 PR-4 C: the bot and the mini ' +
      'app answer that refusal with bot.phone.gateway_required (and the mini app with its own ' +
      'phone step); kept so a stored override still parses.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- NEXA v095 PR-4: the bot-wide phone gate, the gateway rule, the allowed numbers -----
  {
    key: 'bot.phone.required',
    description:
      'NEXA v095 PR-4 A: the phone_verification feature is on and this customer has neither a ' +
      'verified number nor an exemption, so the bot does nothing else until they verify. Asks ' +
      'them to share their OWN number with «📞 Share Contact» under the chat; only their own ' +
      'Telegram account\u2019s number is accepted. Sets the contact keyboard.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.gateway_required',
    description:
      'NEXA v095 PR-4 C: the payment route the customer chose requires a verified phone number ' +
      'and theirs is not verified. Nothing was charged and no payment was started. Sets the ' +
      'contact keyboard: «📞 Share Contact» continues straight to this route\u2019s payment for ' +
      'the same order or top-up once the number is verified; «↩️ انتخاب درگاه دیگر» goes back ' +
      'to the payment methods.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.other_gateway_button',
    description:
      'NEXA v095 PR-4 C: the reply-keyboard button under «📞 Share Contact» on ' +
      'bot.phone.gateway_required that goes back to the payment methods of the same order or ' +
      'top-up. Drawn from the shared catalogue and matched by its text, so an override does ' +
      'not change it.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.iran_only',
    description:
      'NEXA v095 PR-4 B: the setting phone_verification.allowed_numbers is IRAN_ONLY and the ' +
      'customer\u2019s own number is not an Iranian (+98) one. Says only Iranian numbers are ' +
      'accepted. Nothing was stored.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.phone.not_accepted',
    description:
      'NEXA v099 (owner): the customer shared their OWN number while ' +
      'phone_verification.allowed_numbers is IRAN_ONLY and it is not an Iranian (+98) one. The ' +
      'number is stored and marked not accepted; it is not verified. Answers that share, every ' +
      'turn the bot-wide phone gate holds afterwards, and a payment route that needs a verified ' +
      'number, instead of asking for the contact again. Says only Iranian numbers may use the ' +
      'bot and to contact support if this is a mistake; the customer is not blocked, and ' +
      'support and /help stay reachable. Sets the main menu keyboard (no contact button).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- Round 11, B6: the customer's switch for service expiry / volume reminders ----------
  {
    key: 'bot.reminders.opted_out',
    description:
      'Round 11 B6: answers the button that turns the expiry and volume reminders off. Says only ' +
      'the reminders about the customer\u2019s own services stop; payment, delivery, wallet and ' +
      'support notices still arrive. Carries the way back (the opt-in button).',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.reminders.opted_in',
    description:
      'Round 11 B6: answers the button that turns the expiry and volume reminders back on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.reminders.opt_out_button',
    description:
      'Round 11 B6: the button on the support screen that turns the customer\u2019s expiry and ' +
      'volume reminders off. Drawn only while the customer_reminder_opt_out flag is on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.reminders.opt_in_button',
    description:
      'Round 11 B6: the button, on the opted-out reply and on the support screen, that turns the ' +
      'customer\u2019s expiry and volume reminders back on.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.reminders.unavailable',
    description:
      'Round 11 B6: answers an old reminder opt-out / opt-in button while the installation does ' +
      'not offer the choice (the customer_reminder_opt_out flag is off). Nothing is changed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.lucky_wheel',
    description: 'Main-menu label for the lucky wheel. Routes exactly as /wheel.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.digital_shop',
    description: 'Main-menu label for the digital shop. Routes exactly as /shop.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.home',
    description: 'The digital shop: categories and products to choose from.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.category',
    description: 'One category of the digital shop.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The category.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.empty',
    description: 'Nothing is on sale in this part of the digital shop.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.closed',
    description: 'The digital shop takes no order now. Earlier orders stay reachable.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.product',
    description: 'One digital product and its variants.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'description',
        type: 'STRING',
        description: 'What the shop says about it.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.variant',
    description:
      'The order summary of a digital product, before it is placed. Tapping the buy button accepts the terms shown here.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'variant',
        type: 'STRING',
        description: 'The variant.',
        required: true,
        repeatable: false,
      },
      {
        token: 'details',
        type: 'STRING',
        description: 'Region, value, duration and warranty.',
        required: false,
        repeatable: false,
      },
      {
        token: 'unit',
        type: 'STRING',
        description: 'Stars for one.',
        required: true,
        repeatable: false,
      },
      {
        token: 'quantity',
        type: 'NUMBER',
        description: 'How many.',
        required: true,
        repeatable: false,
      },
      {
        token: 'total',
        type: 'STRING',
        description: 'Stars for all of them.',
        required: true,
        repeatable: false,
      },
      {
        token: 'delivery',
        type: 'STRING',
        description: 'At once, or prepared by the shop.',
        required: true,
        repeatable: false,
      },
      {
        token: 'terms',
        type: 'STRING',
        description: 'The terms of sale.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.detail_region',
    description: 'A fact in the order summary.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The region.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.detail_value',
    description: 'A fact in the order summary.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'value',
        type: 'STRING',
        description: 'The denomination.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.detail_duration',
    description: 'A fact in the order summary.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'days',
        type: 'DURATION_DAYS',
        description: 'How long it lasts.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.detail_warranty',
    description: 'A fact in the order summary.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'days',
        type: 'DURATION_DAYS',
        description: 'How long it is covered.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.instant',
    description: 'Delivery happens at once.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.by_hand',
    description: 'An operator prepares the order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.out_of_stock',
    description: 'The product cannot be ordered now.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.changed',
    description: 'The product, its price or its stock changed, so nothing was ordered.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.missing',
    description: 'The order or product is not there, or is not this customer’s.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.orders',
    description: 'The customer’s digital orders.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.no_orders',
    description: 'The customer has no digital order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.order',
    description: 'One digital order, as it stands now.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'variant',
        type: 'STRING',
        description: 'The variant.',
        required: true,
        repeatable: false,
      },
      {
        token: 'code',
        type: 'STRING',
        description: 'The order code.',
        required: false,
        repeatable: false,
      },
      {
        token: 'quantity',
        type: 'NUMBER',
        description: 'How many.',
        required: true,
        repeatable: false,
      },
      {
        token: 'price',
        type: 'STRING',
        description: 'What it cost.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'Where it stands.',
        required: true,
        repeatable: false,
      },
      {
        token: 'note',
        type: 'STRING',
        description: 'What happens next.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.state_awaiting',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_paid',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_preparing',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_partial',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_delivered',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_refunding',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_refunded',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_expired',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.state_cancelled',
    description: 'Where a digital order stands.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_pay',
    description: 'An unpaid order: the Stars invoice is a message of its own.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the order closes.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_web',
    description: 'An unpaid order placed at the shop’s web address.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_wait',
    description: 'A paid order an operator is preparing.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_receive',
    description:
      'A delivered order: what was bought is opened in the Mini App, not sent into the chat.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_period',
    description: 'A line of a delivered order: until when its period runs.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'until',
        type: 'DATE',
        description: 'When it ends.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_period_pending',
    description:
      'A line of a delivered order whose period starts once the shop confirms the activation.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_period_ended',
    description: 'A line of a delivered order whose period has ended.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'until',
        type: 'DATE',
        description: 'When it ends.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_warranty',
    description: 'A line of a delivered order: until when a warranty request is accepted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'until',
        type: 'DATE',
        description: 'When it ends.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_warranty_open',
    description: 'A line of an order that has an open support ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.warranty_ask',
    description: 'Asks what is wrong before a warranty request opens a support ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.warranty_message',
    description:
      'The first message of the support ticket a warranty request opens, as the shop reads it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
      {
        token: 'code',
        type: 'STRING',
        description: 'The order code.',
        required: false,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description: 'The reason the customer pressed.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.warranty_opened',
    description: 'A warranty request was sent to support as a ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_stars_wallet_offer',
    description: 'Shows the original principal before the customer accepts wallet compensation.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'STRING',
        description: 'The exact wallet credit.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.note_stars_wallet_consented',
    description: 'The customer has accepted wallet compensation and it awaits an operator.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.stars_wallet_consent_button',
    description: 'Explicitly accepts wallet compensation for this Stars refund.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_refund_asked',
    description: 'A refund request is waiting for the shop.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.note_refund_declined',
    description: 'The shop declined the refund request, in its own words.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'reason',
        type: 'STRING',
        description: 'What the shop answered.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.cancel_ask',
    description: 'Asks before an unpaid order is cancelled.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.refund_ask',
    description: 'Asks why a refund is wanted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'product',
        type: 'STRING',
        description: 'The product.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.price_stars',
    description: 'A price in Stars.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'stars',
        type: 'STRING',
        description: 'How many Stars.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.item_button',
    description: 'Opens one product or variant, with its price.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The product or variant.',
        required: true,
        repeatable: false,
      },
      {
        token: 'stars',
        type: 'STRING',
        description: 'Stars for one.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.sold_out_button',
    description: 'A product or variant that is out of stock.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The product or variant.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.order_button',
    description: 'Opens one order.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: 'The product or variant.',
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'Where it stands.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.more_button',
    description: 'The next page of a shop list.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.home_button',
    description: 'Back to the digital shop.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.orders_button',
    description: 'The customer’s digital orders.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.fewer_button',
    description: 'One fewer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.add_button',
    description: 'One more.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.buy_button',
    description: 'Accepts the terms shown and places the order.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'stars',
        type: 'STRING',
        description: 'Stars for all of them.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.shop.fill_form_button',
    description: 'Opens the product in the Mini App, where its form is filled in.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.receive_button',
    description: 'Opens the delivered order in the Mini App.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.refresh_button',
    description: 'Reads the order again.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.cancel_button',
    description: 'Asks before cancelling.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.cancel_confirm_button',
    description: 'Cancels the unpaid order.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.refund_button',
    description: 'Asks for a refund.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.warranty_button',
    description: 'Button under a delivered order still under warranty.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.warranty_broken_button',
    description: 'A reason for a warranty request, sent to support as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.warranty_stopped_button',
    description: 'A reason for a warranty request, sent to support as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.warranty_other_button',
    description: 'A reason for a warranty request, sent to support as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.refund_broken_button',
    description: 'A reason for a refund, sent to the shop as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.refund_late_button',
    description: 'A reason for a refund, sent to the shop as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.shop.refund_mistake_button',
    description: 'A reason for a refund, sent to the shop as it reads.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.tickets',
    description:
      "WP-A7: the main-menu button that opens the customer's support tickets. Routes exactly as /tickets.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.miniapp_button',
    description:
      'The label of this bot’s native Mini App menu button and the authenticated inline launch.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.miniapp_open',
    description: 'Shown with the authenticated Mini App launch from the main menu.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.menu.miniapp_unavailable',
    description: 'Shown if the Mini App launch is currently unavailable for this bot.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.support.tickets_button',
    description:
      "WP-A7: the support screen's button (also /paysupport's) that opens the customer's tickets.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.list',
    description: "WP-A7: the heading of the customer's ticket list; one button per ticket follows.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.list_empty',
    description: "WP-A7: the customer's ticket list when they have none.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.list_item_button',
    description: "WP-A7: one ticket in the customer's list: its status, number and category.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'status',
        type: 'STRING',
        description: 'The ticket status label (one of the bot.ticket.status_* texts).',
        required: true,
        repeatable: false,
      },
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: "The ticket's category title.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.new_button',
    description: 'WP-A7: the button that starts a new ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.back_button',
    description: "WP-A7: the button back to the customer's ticket list.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.choose_category',
    description:
      "WP-A7: asks the customer to choose a new ticket's category; one button per active category follows.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_button',
    description: 'WP-A7: one category button, as the operator named it.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'title',
        type: 'STRING',
        description: "The category's title.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.no_categories',
    description: 'WP-A7: no active category exists, so no ticket can be opened now.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.message_prompt',
    description:
      "WP-A7: opens the window that reads a new ticket's first message (text, or a photo or document with a caption).",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'category',
        type: 'STRING',
        description: "The chosen category's title.",
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest message, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.reply_prompt',
    description: "WP-A7: opens the window that reads the customer's reply to one ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest message, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.message_invalid',
    description: 'WP-A7: the message was empty or too long; the window stays open for another try.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'The longest message, in characters.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.attachment_too_large',
    description:
      'WP-A7: the attached file is over the size limit; nothing was saved and the window stays open.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'maxBytes',
        type: 'BYTES',
        description: 'The largest accepted file.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.attachment_type_refused',
    description:
      "WP-A7: the attached file's type is not accepted; nothing was saved and the window stays open.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.created',
    description: 'WP-A7: the new ticket was recorded.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.reply_sent',
    description: "WP-A7: the customer's reply was added to the ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.open_limit',
    description: 'WP-A7: the customer already has the most open tickets allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'max',
        type: 'NUMBER',
        description: 'How many open tickets a customer may have.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.message_limit',
    description: 'WP-A7: the ticket holds the most messages allowed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.view',
    description:
      "WP-A7: one ticket's conversation in the bot: its heading and its latest messages, each rendered from a bot.ticket.line_* text.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: "The ticket's category title.",
        required: true,
        repeatable: false,
      },
      {
        token: 'status',
        type: 'STRING',
        description: 'The ticket status label.',
        required: true,
        repeatable: false,
      },
      {
        token: 'olderLine',
        type: 'STRING',
        description: 'How many older messages are not shown. Absent when none.',
        required: false,
        repeatable: false,
      },
      {
        token: 'conversation',
        type: 'STRING',
        description: 'The latest messages, oldest first.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.view_older',
    description: 'WP-A7: the line saying how many older messages the conversation view leaves out.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'count',
        type: 'NUMBER',
        description: 'How many older messages are not shown.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_customer',
    description: "WP-A7: one of the customer's own messages in the conversation view.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was sent.',
        required: true,
        repeatable: false,
      },
      {
        token: 'text',
        type: 'STRING',
        description:
          'The message, possibly shortened, with an attachment marker when it carries a file.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_support',
    description: "WP-A7: one of support's messages in the conversation view.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was sent.',
        required: true,
        repeatable: false,
      },
      {
        token: 'text',
        type: 'STRING',
        description: 'The message, possibly shortened.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_ai',
    description:
      "Phase 4 PR-4: one of the support assistant's (AI) messages in the conversation view. Never shown as an administrator's.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was sent.',
        required: true,
        repeatable: false,
      },
      {
        token: 'text',
        type: 'STRING',
        description: 'The message, possibly shortened.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_closed_by_customer',
    description: 'WP-A7: the conversation records that the customer closed the ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was closed.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_closed_by_support',
    description: 'WP-A7: the conversation records that support closed the ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was closed.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_reopened',
    description: 'WP-A7: the conversation records that support reopened the ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was reopened.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_system',
    description: 'A ticket event whose type this installation does not yet display by name.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When the event occurred.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.line_escalated',
    description:
      'TB7: the conversation records that a Telegram Business chat was handed to support here.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'at',
        type: 'DATETIME',
        description: 'When it was handed over.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.attachment_marker',
    description: 'WP-A7: marks a message in the conversation view that carries a file.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.reply_button',
    description: 'WP-A7: the button that opens the reply window for a ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.close_button',
    description: 'WP-A7: the button that asks whether to close a ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.close_ask',
    description:
      'WP-A7: the question before a customer closes their ticket; nothing is written yet.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.reopen_button',
    description: 'Open a recently closed ticket the customer owns.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.close_confirm_button',
    description: 'WP-A7: the one button that closes the ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.closed',
    description: 'WP-A7: the customer closed their ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.already_closed',
    description: 'WP-A7: a message or close for a ticket that is already closed.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.not_found',
    description: "WP-A7: the ticket is not the customer's own, or does not exist.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.status_open',
    description: 'WP-A7: the label of an OPEN ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.status_waiting_for_customer',
    description: 'WP-A7: the label of a ticket waiting for the customer.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.status_waiting_for_support',
    description: 'WP-A7: the label of a ticket waiting for support.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.status_closed',
    description: 'WP-A7: the label of a CLOSED ticket.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.support_replied',
    description:
      "WP-A7: the customer notification for support's reply (TICKET_REPLY). Every value is read at send time from the ticket message the notification names; the one button opens the ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: "The ticket's category title.",
        required: true,
        repeatable: false,
      },
      {
        token: 'text',
        type: 'STRING',
        description: "Support's reply, exactly as stored in the ticket.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.ai_replied',
    description:
      "Phase 4 PR-4: the customer notification for the support assistant's (AI) answer in a ticket (TICKET_REPLY on a message the assistant wrote). Every value is read at send time from the ticket message the notification names; the one button opens the ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: "The ticket's category title.",
        required: true,
        repeatable: false,
      },
      {
        token: 'text',
        type: 'STRING',
        description: "The assistant's reply, exactly as stored in the ticket.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.ai_open_in_bot',
    description:
      "Phase 4 PR-4: the line the support assistant's ticket answer ends with when it points the customer at one of the bot's own flows (buy, renew, add-on, location, trial, link rotation, wallet top-up, or a service's card). A ticket reply has no buttons of its own, so the bot link, built by NEXA and never written by the model, is the text.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'link',
        type: 'STRING',
        description: "NEXA\\'s deep link into the bot (https://t.me/<bot>?start=sai-…).",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.ticket.support_attachment',
    description:
      "HF-A7: the caption on the file support attached to a reply (TICKET_REPLY_ATTACHMENT). The file is sent beside the reply's own message; the values are read at send time from the ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'number',
        type: 'NUMBER',
        description: 'The ticket number.',
        required: true,
        repeatable: false,
      },
      {
        token: 'category',
        type: 'STRING',
        description: "The ticket's category title.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.incident.notice',
    description:
      "Phase E3: an operator's notice about an incident or maintenance window, to a customer it affects (INCIDENT_NOTICE). The message is read at send time from the incident's communication row.",
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'message',
        type: 'STRING',
        description: 'The customer-facing message the operator wrote for this incident.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.direct_message.text',
    description:
      'Phase A2: a direct message an operator wrote to this one customer from Customer 360 (DIRECT_MESSAGE). The text is read at send time from the message row the notification names.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'text',
        type: 'STRING',
        description: "The operator's message, exactly as stored.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.direct_message.media',
    description:
      'Phase A2: the caption on a photo or document an operator sent this one customer from Customer 360 (DIRECT_MESSAGE_MEDIA). The caption is read at send time from the message row; a message without one drops its line.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'caption',
        type: 'STRING',
        description: "The operator's caption, exactly as stored, when there is one.",
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_button.text',
    description:
      'R10 D2: the message an owner-defined main-menu button of kind text sends when tapped. The text is read at send time from the button row; it goes out as plain text, so no markup the operator typed is interpreted.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'text',
        type: 'STRING',
        description: "The operator's text, exactly as stored.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_button.caption',
    description:
      'R10 D2: the caption on the photo or document an owner-defined main-menu button sends when tapped. Read at send time from the button row; plain text.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'caption',
        type: 'STRING',
        description: "The operator's caption, exactly as stored.",
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_button.link',
    description:
      'R10 D2: the message an owner-defined main-menu button of kind link answers with; the link itself is the inline button under it. The operator may add a note, and a button without one drops that line.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'text',
        type: 'STRING',
        description: "The operator's note, exactly as stored, when there is one.",
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.custom_button.open_link_button',
    description: "R10 D2: the inline button under a link answer; it opens the operator's link.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.custom_button.unavailable',
    description:
      'R10 D2: the answer to a tap on an owner-defined main-menu button that is no longer available: the feature is off, the button was removed or hidden for this bot, or it is not on the published menu. Sent for a keyboard that was drawn before the change.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.view_button',
    description: "WP-A7: the notification's button that opens the ticket.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_default_1',
    description:
      "WP-A7: default ticket category 1, copied into a tenant's categories the first time they are read. An override here is the tenant's default.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_default_2',
    description:
      "WP-A7: default ticket category 2, copied into a tenant's categories the first time they are read. An override here is the tenant's default.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_default_3',
    description:
      "WP-A7: default ticket category 3, copied into a tenant's categories the first time they are read. An override here is the tenant's default.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_default_4',
    description:
      "WP-A7: default ticket category 4, copied into a tenant's categories the first time they are read. An override here is the tenant's default.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  {
    key: 'bot.ticket.category_default_5',
    description:
      "WP-A7: default ticket category 5, copied into a tenant's categories the first time they are read. An override here is the tenant's default.",
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // --- Round N: broadcast and safe mass actions (docs/round-n-broadcast-audit.md) ---------
  {
    key: 'bot.broadcast.message',
    description:
      'Round N (B1): the wrapper every broadcast is sent in — as the text of a text broadcast ' +
      'and as the caption of a photo, video or document. {message} is the operator\u2019s own ' +
      'broadcast body, rendered for the recipient at send time from the RAW body the broadcast ' +
      'stores. A tenant may add a header or a footer here; it applies to every broadcast.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'message',
        type: 'STRING',
        description: 'The broadcast\u2019s own text, as the operator wrote it, for this recipient.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.mass_credited',
    description:
      'Round N (B2): told to a customer whose wallet a mass credit reached, when the operator ' +
      'chose to notify. The amount is read at send time from the MASS_CREDIT ledger entry the ' +
      'notification names \u2014 a reader, not a payload (ADR 0030 \u00a71).',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'What the mass credit put on this customer\u2019s wallet.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.referral_commission_credited',
    description: 'Sent to the referrer after a new purchase commission is credited.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'purchase',
        type: 'MONEY',
        description: 'The purchase total that the commission was based on.',
        required: true,
        repeatable: false,
      },
      {
        token: 'percent',
        type: 'NUMBER',
        description: 'The recorded referral commission percentage.',
        required: true,
        repeatable: false,
      },
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The commission credited to the wallet.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'Current wallet balance in the credited currency.',
        required: true,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.admin_credited',
    description:
      'R4 A5: told to a customer when an administrator credits their wallet by hand (Web Admin ' +
      'or the Telegram panel). Every value is read at send time from the ADMIN_CREDIT ledger ' +
      'entry the notification names \u2014 a reader, not a payload (ADR 0030 \u00a71). Never ' +
      'sent for an imported opening balance or any other ledger reason.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount of the adjustment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The wallet balance right after this entry, from the ledger.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description:
          'The administrator\u2019s note, only when they ticked «نمایش دلیل به مشتری»; absent ' +
          'otherwise, and its line is dropped.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.wallet.admin_debited',
    description:
      'R4 A5: told to a customer when an administrator debits their wallet by hand (Web Admin ' +
      'or the Telegram panel). Every value is read at send time from the ADMIN_DEBIT ledger ' +
      'entry the notification names \u2014 a reader, not a payload (ADR 0030 \u00a71). Never ' +
      'sent for an imported opening balance or any other ledger reason.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'amount',
        type: 'MONEY',
        description: 'The amount of the adjustment.',
        required: true,
        repeatable: false,
      },
      {
        token: 'balance',
        type: 'MONEY',
        description: 'The wallet balance right after this entry, from the ledger.',
        required: true,
        repeatable: false,
      },
      {
        token: 'reason',
        type: 'STRING',
        description:
          'The administrator\u2019s note, only when they ticked «نمایش دلیل به مشتری»; absent ' +
          'otherwise, and its line is dropped.',
        required: false,
        repeatable: false,
      },
    ],
  },
  {
    key: 'bot.service.gift_applied',
    description:
      'Round N (B2): told to a customer whose service a mass traffic or time grant reached, ' +
      'only after the provider AUTHORITATIVELY applied it and only when the operator chose to ' +
      'notify. Exactly one of {traffic} and {days} is present; the line of the other is dropped.',
    format: 'PLAIN_TEXT',
    placeholders: [
      {
        token: 'service',
        type: 'STRING',
        description: 'The service\u2019s account name on the panel, as the service card shows it.',
        required: true,
        repeatable: false,
      },
      {
        token: 'traffic',
        type: 'BYTES',
        description: 'The traffic added, for a traffic grant.',
        required: false,
        repeatable: false,
      },
      {
        token: 'days',
        type: 'DURATION_DAYS',
        description: 'The days added, for a time grant.',
        required: false,
        repeatable: false,
      },
    ],
  },
  /*
   * Premium UI (`docs/premium-ui-audit.md`): the one message the appearance page sends.
   */
  {
    key: 'bot.appearance.test_message',
    description:
      'The human-readable part of the test message «ارسال پیام آزمایشی» sends to the ' +
      'signed-in administrator\u2019s own Telegram chat, through the bot they chose. The ' +
      'messenger appends a fixed line carrying every appearance slot\u2019s marker below it, ' +
      'so the icons under test never depend on this body; a marker typed here renders as ' +
      'its fallback emoji.',
    format: 'PLAIN_TEXT',
    placeholders: [],
  },
  // Round 4 PR-D: the operations log group's messages, one definition each.
  ...OPS_LOG_TEMPLATES,
  ...RESELLER_REQUEST_TEMPLATES,
  // Reseller-phase PR-6: the dedicated bot's activation link and its fee notice.
  ...RESELLER_BOT_TEMPLATES,
  // PR-4 (reseller web panel): the bot's way in and the new-device notice.
  ...RESELLER_PANEL_TEMPLATES,
] as const satisfies readonly TemplateDefinition[];

export type TemplateKey = (typeof TEMPLATES)[number]['key'];

export const TEMPLATE_KEYS: readonly TemplateKey[] = TEMPLATES.map((t) => t.key as TemplateKey);

// These fields carry rendered fragments or the operator's catalog text. Runtime values
// outside this list cannot introduce appearance markers into a composed template.
const TRUSTED_APPEARANCE_VALUES = new Map<string, ReadonlySet<string>>([
  ['bot.broadcast.message', new Set(['message'])],
  ['bot.service.delivery_tutorial', new Set(['text'])],
  ['bot.faq.item', new Set(['question', 'answer'])],
  ['bot.faq.page', new Set(['content'])],
  ['bot.terms.required', new Set(['title', 'body'])],
  ['bot.terms.updated', new Set(['title', 'body'])],
  [
    'bot.order.preinvoice',
    new Set([
      'description',
      'discountLine',
      'cashbackLine',
      'locationsBlock',
      'featuresBlock',
      'customBlock',
      'devicesBlock',
      'locationChangeBlock',
    ]),
  ],
  ['bot.wallet.summary', new Set(['phoneState', 'customerGroup'])],
  ['bot.wallet.history', new Set(['lines'])],
  ['bot.service.status_with_notice', new Set(['status', 'notice'])],
  [
    'bot.service.card',
    new Set([
      'status',
      'usedTraffic',
      'remainingTraffic',
      'noExpiry',
      'lastSeen',
      'rotateHint',
      'locationRemaining',
    ]),
  ],
  ['bot.service.location_choice', new Set(['locationRemaining'])],
]);

export function templateValueAllowsAppearance(key: string, token: string): boolean {
  return TRUSTED_APPEARANCE_VALUES.get(key)?.has(token) === true;
}

// Full customer messages sent through the shared Telegram appearance renderer.
// Button labels, invoice fields and fragments assembled into a different template retain
// their existing rules.
const CUSTOMER_DIRECT_EMOJI_TEMPLATES = new Set<TemplateKey>([
  'bot.channels.join_required',
  'bot.channels.still_missing',
  'bot.terms.required',
  'bot.terms.updated',
  'bot.terms.accepted',
  'bot.blocked',
  'bot.blocked_spam',
  'bot.blocked_with_reason',
  'bot.account.unblocked',
  'bot.order.summary',
  'bot.order.preinvoice',
  'bot.order.summary_discounted',
  'bot.order.summary_cashback',
  'bot.order.summary_discounted_cashback',
  'bot.order.awaiting_payment',
  'bot.order.unavailable',
  'bot.order.expired_screen',
  'bot.order.cancelled_screen',
  'bot.order.settled',
  'bot.order.refunded_to_wallet',
  'bot.order.pending_reminder',
  'bot.recovery.selection',
  'bot.recovery.checkout',
  'bot.recovery.expired',
  'bot.recovery.inactive',
  'bot.digital_recovery.selection',
  'bot.digital_recovery.checkout',
  'bot.digital_recovery.expired',
  'bot.digital_recovery.inactive',
  'bot.wallet.balance',
  'bot.wallet.summary',
  'bot.wallet.history',
  'bot.wallet.low_balance',
  'bot.digital.subscription_ending',
  'bot.digital.subscription_ended',
  'bot.wallet.topup_credited',
  'bot.wallet.topup_gift_credited',
  'bot.wallet.referral_commission_credited',
  'bot.payment.receipt_credited_to_wallet',
  'bot.payment.gateway_late_credited',
  'bot.payment.manual_instructions',
  'bot.payment.transfer_instructions',
  'bot.payment.gateway_choose',
  'bot.payment.gateway_invoice',
  'bot.payment.gateway_card_invoice',
  'bot.payment.gateway_invoice_order_fee',
  'bot.payment.gateway_invoice_topup_fee',
  'bot.payment.gateway_confirmed',
  'bot.payment.gateway_failed',
  'bot.payment.gateway_unavailable',
  'bot.payment.gateway_unknown',
  'bot.payment.gateway_late_credited_screen',
  'bot.payment.pending_reminder',
  'bot.payment.rejected',
  'bot.payment.expired',
  'bot.payment.fx_unavailable',
  'bot.service.detail',
  'bot.service.card',
  'bot.service.list_empty',
  'bot.service.not_found',
  'bot.service.delivered_files_only',
  'bot.service.provisioning',
  'bot.service.provision_delayed',
  'bot.service.expiry_first',
  'bot.service.expiry_second',
  'bot.service.expired',
  'bot.service.usage_first',
  'bot.service.usage_second',
  'bot.service.usage_final',
  'bot.service.expiry_early',
  'bot.service.expiry_day',
  'bot.service.auto_renew_funds_short',
  'bot.service.auto_delete_warning',
  'bot.service.auto_renew_price_changed',
  'bot.service.action_succeeded',
  'bot.service.action_failed',
  'bot.service.renewed',
  'bot.service.addon_traffic_added',
  'bot.service.addon_time_added',
  'bot.service.addon_paid',
  'bot.service.renew_paid',
  'bot.service.action_unavailable',
  'bot.referral.invite',
  'bot.referral.unconfigured',
  'bot.service.delivered',
  'bot.service.delivered_qr_caption',
  'bot.service.link_qr_caption',
  'bot.service.delivery_tutorial',
  'bot.service.file_caption',
  'bot.service.connection_file_caption',
  'bot.service.connection_files_caption',
  'bot.service.qr_caption_sublink',
  'bot.service.qr_caption_singbox',
  'bot.support.contact',
  'bot.support.unconfigured',
  'bot.support.handoff_notice',
  'bot.ticket.created',
  'bot.ticket.reply_sent',
  'bot.ticket.closed',
  'bot.ticket.support_replied',
  'bot.ticket.ai_replied',
  'bot.ticket.support_attachment',
]);
const TEMPLATE_BY_KEY = new Map<string, TemplateDefinition>();
for (const item of TEMPLATES) {
  const definition: TemplateDefinition = item;
  TEMPLATE_BY_KEY.set(
    item.key,
    CUSTOMER_DIRECT_EMOJI_TEMPLATES.has(item.key)
      ? { ...definition, allowsDirectCustomEmoji: true }
      : definition,
  );
}

export function templateDefinition(key: TemplateKey): TemplateDefinition {
  const found = TEMPLATE_BY_KEY.get(key);
  if (!found) {
    throw new Error(`Unknown template key: ${key}. Template keys are a frozen contract.`);
  }
  return found;
}

export function isTemplateKey(value: string): value is TemplateKey {
  return TEMPLATE_BY_KEY.has(value);
}

export function templateAllowsDirectCustomEmoji(key: string): boolean {
  return TEMPLATE_BY_KEY.get(key)?.allowsDirectCustomEmoji === true;
}

/**
 * A value supplied for one declared placeholder.
 *
 * `Money` is a member so that a `MONEY` placeholder cannot be satisfied by a
 * bare number. The legacy system's `{price}` is a bare number with its unit
 * typed into the surrounding copy, which is how one card-to-card template came
 * to say تومان where its twin says ریال for the same token.
 */
export type TemplateValue = string | number | bigint | Date | Money;

/** Values supplied for a template's declared placeholders. */
export type TemplateValues = Readonly<Record<string, TemplateValue>>;

export function isMoneyValue(value: TemplateValue): value is Money {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    'amountMinor' in value &&
    'currency' in value
  );
}

/**
 * One sample value, as a text field can hold it, turned into the type its
 * placeholder declares.
 *
 * A preview form is text inputs, and a `DATETIME` placeholder needs a `Date`
 * while a `MONEY` one needs an amount AND a currency. Without a coercion at the
 * seam, those two placeholder types were unreachable from the admin screen and
 * a `NUMBER` one was rejected on every attempt — the field could only ever send
 * a string, and the validator only ever accepted a number.
 *
 * The text forms are stated once, here, rather than in each surface:
 *
 *   - `NUMBER`, `DURATION_DAYS`, `BYTES`, `TRAFFIC_LIMIT` — a whole number, e.g. `30`.
 *   - `DATETIME` — anything `Date` parses, in practice ISO-8601, e.g.
 *     `2026-09-02T08:00:00Z`.
 *   - `MONEY` — minor units and a currency, e.g. `1250000 IRR`. Two parts on
 *     purpose: the legacy `{price}` is a bare number whose unit lives in the
 *     surrounding copy, which is how one card-to-card template came to say
 *     تومان where its twin says ریال for the same token.
 *   - `STRING` — itself.
 *
 * A refusal names the token and the form expected, because the person typing is
 * the person who has to fix it.
 */
export type CoercedTemplateValue =
  | { readonly ok: true; readonly value: TemplateValue }
  | { readonly ok: false; readonly problem: string };

export function coerceTemplateValue(
  placeholder: PlaceholderDefinition,
  raw: string,
): CoercedTemplateValue {
  const bad = (expected: string): CoercedTemplateValue => ({
    ok: false,
    problem: `{${placeholder.token}} is declared ${placeholder.type} and needs ${expected}; received ${JSON.stringify(raw)}.`,
  });

  switch (placeholder.type) {
    case 'STRING':
      return { ok: true, value: raw };

    case 'NUMBER':
    case 'DURATION_DAYS':
    case 'BYTES':
    case 'TRAFFIC_LIMIT': {
      const trimmed = raw.trim();
      // A whole number, and `Number('')` is 0 — which would silently turn an
      // empty field into a supplied zero, and zero means something specific
      // enough in this system to have its own registry field.
      if (!/^-?\d{1,20}$/.test(trimmed)) return bad('a whole number such as 30');

      // And a number JavaScript can actually hold. `Number('9'.repeat(400))` is
      // `Infinity` and `Number('9007199254740993')` is a DIFFERENT integer —
      // both of which would have been rendered into a preview whose whole
      // purpose is showing the administrator what they will really get.
      // `money()` refuses an unsafe integer for the same reason; this branch
      // was the one that did not.
      const value = Number(trimmed);
      if (!Number.isSafeInteger(value)) {
        return bad('a whole number JavaScript can represent exactly');
      }
      return { ok: true, value };
    }

    case 'DATETIME':
    case 'DATE':
    case 'TIME': {
      const trimmed = raw.trim();
      // ISO-8601 or nothing. `new Date` alone accepts JavaScript's legacy
      // parsing, under which `'0'` is the year 2000 and `'2026-02-30'` is the
      // 2nd of March — a typo silently becoming a plausible date, in a
      // preview that exists to show what will really be sent.
      if (
        !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(
          trimmed,
        )
      ) {
        return bad('an ISO-8601 date such as 2026-09-02T08:00:00Z');
      }
      const at = new Date(trimmed);
      if (Number.isNaN(at.getTime())) {
        return bad('an ISO-8601 date such as 2026-09-02T08:00:00Z');
      }
      // A date that does not round-trip is one `Date` silently rolled over:
      // `2026-02-30` parses and comes back as the 2nd of March.
      //
      // Compared against the date AS WRITTEN, not against its UTC form. The
      // first version compared `toISOString()` with the typed prefix, which
      // rejected every valid offset that crosses midnight —
      // `2026-09-02T00:30:00+02:00` is the 1st of September in UTC — after the
      // pattern above had explicitly accepted offsets.
      const [year = 0, month = 0, day = 0] = trimmed.slice(0, 10).split('-').map(Number);
      const asWritten = new Date(Date.UTC(year, month - 1, day));
      if (
        asWritten.getUTCFullYear() !== year ||
        asWritten.getUTCMonth() !== month - 1 ||
        asWritten.getUTCDate() !== day
      ) {
        return bad('a real calendar date');
      }
      return { ok: true, value: at };
    }

    case 'MONEY': {
      // The amount is BOUNDED. `BigInt` accepts a million digits and the money
      // formatter's thousands-separator regex is quadratic in the digit count,
      // so an unbounded amount from a `templates.view` holder was a one-request
      // way to stall the event loop.
      const match = /^(-?\d{1,30})\s+([A-Za-z]{3,4})$/.exec(raw.trim());
      if (!match?.[1] || !match[2]) {
        return bad('minor units and a currency, such as 1250000 IRR');
      }
      const currency = currencyCodeSchema.safeParse(match[2].toUpperCase());
      if (!currency.success) {
        return bad(`a known currency, one of ${CURRENCY_CODES.join(', ')}`);
      }
      return { ok: true, value: money(BigInt(match[1]), currency.data) };
    }
  }
}

/**
 * A whole form of sample values, coerced together.
 *
 * Every field is attempted even after one fails, so a form with three wrong
 * fields reports three problems rather than the first one three times.
 */
export function coerceTemplateValues(
  definition: TemplateDefinition,
  raw: Readonly<Record<string, string>>,
): { readonly values: TemplateValues; readonly problems: readonly string[] } {
  const values: Record<string, TemplateValue> = {};
  const problems: string[] = [];

  for (const placeholder of definition.placeholders) {
    // `hasOwnProperty`, not a bare index. A token is an ASCII identifier, and
    // `toString` and `constructor` are ASCII identifiers: reading one straight
    // off the object returns a function from `Object.prototype`, and the
    // `.trim()` below then throws a TypeError out of a preview. No template
    // declares such a token today, which is precisely why it would have been
    // found by whoever added the first one.
    const supplied = Object.prototype.hasOwnProperty.call(raw, placeholder.token)
      ? raw[placeholder.token]
      : undefined;
    // An absent field and an empty one both mean "no sample for this token".
    // The preview reports it as unresolved and leaves the token in place.
    if (typeof supplied !== 'string' || supplied.trim() === '') continue;

    const coerced = coerceTemplateValue(placeholder, supplied);
    if (coerced.ok) values[placeholder.token] = coerced.value;
    else problems.push(coerced.problem);
  }

  // A token the catalogue does not declare cannot be rendered and is not
  // silently dropped: an administrator who typed one is told, rather than
  // shown a preview that ignored their input.
  for (const token of Object.keys(raw)) {
    if (!definition.placeholders.some((placeholder) => placeholder.token === token)) {
      problems.push(`{${token}} is not declared for this template.`);
    }
  }

  return { values, problems };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Why a body was refused.
 *
 * Structured rather than a string, because three surfaces render these: the web
 * editor beside the field, the HTTP layer as an error payload, and the tests as
 * assertions. A prose sentence would be re-parsed by at least one of them.
 */
export const TEMPLATE_BODY_ISSUES = [
  'EMPTY',
  'TOO_LONG',
  'UNKNOWN_PLACEHOLDER',
  'MISSING_REQUIRED_PLACEHOLDER',
  'REPEATED_PLACEHOLDER',
  /** Premium UI: `{icon:…}` names a slot `APPEARANCE_SLOTS` does not declare. */
  'UNKNOWN_ICON',
] as const;
export type TemplateBodyIssueKind = (typeof TEMPLATE_BODY_ISSUES)[number];

export interface TemplateBodyIssue {
  readonly kind: TemplateBodyIssueKind;
  /** The offending token, where the issue is about one. */
  readonly token?: string;
  readonly detail: string;
}

/**
 * The tags Telegram's HTML parse mode understands (Bot API, "HTML style"). Used only to tell
 * an override written for HTML from one written as plain text (`legacyPlainOverrides`).
 */
const TELEGRAM_HTML_TAG =
  /<\/?(?:b|strong|i|em|u|ins|s|strike|del|span|tg-spoiler|a|tg-emoji|code|pre|blockquote)(?:\s[^>]*)?>/iu;

/**
 * R8 A2: a tenant override's body as it must reach the renderer of a key that was plain text
 * before it became `TELEGRAM_HTML` (`TemplateDefinition.legacyPlainOverrides`). An override
 * with no Telegram HTML tag was written as plain text, so its `&`, `<` and `>` are escaped
 * and it reads exactly as it did; an override that uses a tag was written for HTML and is
 * returned unchanged. Any other key's body is returned unchanged. Placeholders and icon
 * markers carry none of the three characters, so they survive the escape as written.
 */
export function overrideBodyForFormat(definition: TemplateDefinition, body: string): string {
  if (definition.legacyPlainOverrides !== true || definition.format !== 'TELEGRAM_HTML') {
    return body;
  }
  if (TELEGRAM_HTML_TAG.test(body)) return body;
  return body.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

/** Direct emoji emit HTML tags. Find markers where Telegram permits no nested entity. */
function htmlRestrictedEmojiMarkers(body: string): ReadonlySet<string> {
  const found = new Set<string>();
  const collect = (text: string) => {
    for (const marker of appearanceMarkersIn(text)) found.add(marker);
  };
  const literalTags: string[] = [];
  let tagStart = -1;
  let textStart = 0;
  let quote: '"' | "'" | undefined;
  for (let at = 0; at < body.length; at += 1) {
    const character = body[at];
    if (tagStart === -1) {
      if (character === '<') {
        if (literalTags.length > 0) collect(body.slice(textStart, at));
        tagStart = at;
      }
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      const tag = body.slice(tagStart, at + 1);
      collect(tag);
      const literal = /^<(\/?)(code|pre|tg-emoji)(?=[\s/>])/iu.exec(tag);
      const name = literal?.[2]?.toLowerCase();
      if (name !== undefined) {
        if (literal?.[1] === '/') {
          if (literalTags.at(-1) === name) literalTags.pop();
        } else if (!tag.endsWith('/>')) literalTags.push(name);
      }
      tagStart = -1;
      textStart = at + 1;
    }
  }
  if (tagStart !== -1) collect(body.slice(tagStart));
  else if (literalTags.length > 0) collect(body.slice(textStart));
  return found;
}

/**
 * Validates a raw body against one key's declaration.
 *
 * Pure, and exported from the frozen contracts on purpose: the web editor, the
 * application service and the tests must agree on what is valid, and the way to
 * guarantee that is for there to be one function rather than three that look
 * alike.
 *
 * Takes a definition rather than a key so the rules can be exercised against a
 * declaration that is not in the registry. Every branch of the type check below
 * is reachable that way, including the ones for placeholder types no registered
 * key uses yet — the type vocabulary is a Phase 0 contract, and a rule that
 * cannot be tested until some future phase registers a key is a rule nobody has
 * checked.
 *
 * Placeholders are checked against THIS KEY's declaration and never against a
 * global vocabulary. In the legacy system `{time}` means "now" in the start text
 * and "service duration" in the renewal invoice; a global vocabulary would have
 * to pick one and would be wrong in the other template.
 */
export function validateTemplateBody(
  definition: TemplateDefinition,
  body: string,
): TemplateBodyIssue[] {
  const key = definition.key;
  const issues: TemplateBodyIssue[] = [];

  if (body.trim().length === 0) {
    issues.push({ kind: 'EMPTY', detail: 'A template body may not be empty or only whitespace.' });
  }
  const ceiling = Math.min(
    TEMPLATE_BODY_MAX_LENGTH,
    definition.maxLength ?? TEMPLATE_BODY_MAX_LENGTH,
  );
  if (body.length > ceiling) {
    issues.push({
      kind: 'TOO_LONG',
      detail: `A template body for ${key} may be at most ${ceiling} characters; this one is ${body.length}.`,
    });
  }

  const declared = new Map(definition.placeholders.map((p) => [p.token, p]));
  const used = placeholderTokensIn(body);
  const counts = new Map<string, number>();
  for (const token of used) counts.set(token, (counts.get(token) ?? 0) + 1);

  for (const [token, count] of counts) {
    const placeholder = declared.get(token);
    if (!placeholder) {
      issues.push({
        kind: 'UNKNOWN_PLACEHOLDER',
        token,
        detail: `{${token}} is not declared for ${key}. A token this key does not declare would be sent to customers as literal text.`,
      });
      continue;
    }
    if (count > 1 && !placeholder.repeatable) {
      issues.push({
        kind: 'REPEATED_PLACEHOLDER',
        token,
        detail: `{${token}} may appear only once in ${key}; it appears ${count} times.`,
      });
    }
  }

  for (const placeholder of definition.placeholders) {
    if (placeholder.required && !counts.has(placeholder.token)) {
      issues.push({
        kind: 'MISSING_REQUIRED_PLACEHOLDER',
        token: placeholder.token,
        detail: `${key} requires {${placeholder.token}}: ${placeholder.description}`,
      });
    }
  }

  // Only templates sent through appearance decoration accept direct IDs. In HTML
  // templates a direct marker belongs in message text, outside the tag syntax.
  const restrictedMarkers =
    definition.allowsDirectCustomEmoji === true && definition.format === 'TELEGRAM_HTML'
      ? htmlRestrictedEmojiMarkers(overrideBodyForFormat(definition, body))
      : undefined;
  for (const slot of new Set(appearanceMarkersIn(body))) {
    if (isAppearanceSlot(slot)) continue;
    if (
      definition.allowsDirectCustomEmoji === true &&
      parseCustomEmojiMarkerBody(slot) !== null &&
      restrictedMarkers?.has(slot) !== true
    )
      continue;
    issues.push({
      kind: 'UNKNOWN_ICON',
      token: `icon:${slot}`,
      detail: `{icon:${slot}} is not a valid icon at this position in ${key}; known slots are ${APPEARANCE_SLOTS.join(', ')}.`,
    });
  }

  return issues;
}

/**
 * Checks that supplied values match their declared types.
 *
 * Separate from body validation because it answers a different question at a
 * different time: a body is validated when an administrator saves it, values are
 * validated when a message is rendered.
 *
 * `requireAll` distinguishes the two callers. Sending a message with a required
 * placeholder unsupplied is a bug, and refusing it is right. PREVIEWING one is
 * not: an administrator asking what a body will look like has usually typed no
 * sample values at all, and the honest answer is the body with its placeholders
 * still visible, reported as unresolved — not an error message.
 */
export function validateTemplateValues(
  definition: TemplateDefinition,
  values: TemplateValues,
  options: { readonly requireAll?: boolean } = {},
): string[] {
  const requireAll = options.requireAll ?? true;
  const problems: string[] = [];
  for (const placeholder of definition.placeholders) {
    const value = values[placeholder.token];
    if (value === undefined) {
      if (placeholder.required && requireAll) {
        problems.push(`Missing value for {${placeholder.token}}.`);
      }
      continue;
    }
    const wrong = (expected: string) =>
      problems.push(
        `{${placeholder.token}} is declared ${placeholder.type} and needs ${expected}; received ${
          isMoneyValue(value) ? 'Money' : value instanceof Date ? 'Date' : typeof value
        }.`,
      );

    switch (placeholder.type) {
      case 'MONEY':
        if (!isMoneyValue(value)) wrong('a Money value');
        break;
      case 'DATETIME':
      case 'DATE':
      case 'TIME':
        if (!(value instanceof Date)) wrong('a Date');
        break;
      case 'NUMBER':
      case 'DURATION_DAYS':
      case 'BYTES':
      case 'TRAFFIC_LIMIT':
        if (typeof value !== 'number' && typeof value !== 'bigint') wrong('a number or bigint');
        break;
      case 'STRING':
        if (typeof value !== 'string') wrong('a string');
        break;
    }
  }
  return problems;
}

/**
 * The translation port.
 *
 * Declared here so domain and application code can render text without
 * depending on any i18n implementation. `@nexa/i18n` implements it for both the
 * server/Telegram side and the web shell — one catalogue, two consumers.
 *
 * Surfaces may not pass raw strings to a send call; CI rejects it.
 */
export interface Translator {
  readonly locale: string;
  translate(key: TemplateKey, values?: TemplateValues): string;
  has(key: TemplateKey): boolean;
}
