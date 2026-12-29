import type {
  BotInstanceId,
  OperationalEventRecorder,
  ScopeContext,
  TemplateKey,
  TemplateValues,
  TenantContext,
} from '@nexa/contracts';
import {
  ADMIN_MENU_BUTTON,
  APPEARANCE_TEST_REPLY_PREFIX,
  isTemplateKey,
  overrideBodyForFormat,
  type AppearanceDeliveryPreview,
  type AppearanceDeliveryResponse,
  MAIN_MENU_BUTTONS,
  errors,
  isMoneyValue,
  mainMenuButtonIsGated,
  packMainMenuRows,
  templateDefinition,
  APPEARANCE_SLOTS,
  APPEARANCE_PREVIEW_MAX_BYTES,
  appearanceMarker,
  buttonEmojiLabel,
  customEmojiMarker,
  categoryButtonIconOf,
  categoryButtonStyleOf,
  categoryButtonText,
  categoryIconOf,
  inlineButtonAllowsEmojiCleanup,
  inlineButtonIconOf,
  inlineButtonStyleOf,
  isPaymentLayoutButton,
  paymentButtonText,
  isCaptchaAnswerButton,
  CUSTOMER_NOTIFICATION_TEMPLATES,
  MESSAGING_ERROR_CODES,
  type AppearanceTestErrorCode,
  type AppearanceEmojiPreview,
  type CategoryColors,
  type CategoryIcons,
  type InlineButtonIcons,
  type InlineButtonStyles,
  type PaymentMethodAppearances,
} from '@nexa/contracts';
import { arrangePaymentButtons } from '../application/inline-buttons.js';
import { telegramFetchFile } from '../../../../infrastructure/telegram/fetch-file.js';
import {
  CATALOGUE_FA,
  formatMoney,
  formatMoneyIsolated,
  renderAppearancePreview,
} from '@nexa/i18n';
import {
  buttonsHaveIcons,
  withoutButtonIcons,
  callbackAnswerBody,
  chatAccessProblemOf,
  editMessageBody,
  isMessageNotModified,
  fileMessageBody,
  fileUploadBody,
  mediaGroupUploadBody,
  telegramExistingCustomEmoji,
  telegramCustomEmojiStickerFiles,
  telegramSend,
  telegramVerifyInlineKeyboardEmoji,
  textMessageBody,
  // R2: the caption edit, the keyboard removal and the deletion.
  clearKeyboardBody,
  deleteMessageBody,
  editCaptionBody,
  editMediaBody,
  type TelegramButton,
  type TelegramReplyKeyboardButton,
  type TelegramRequest,
  type TelegramSendOutcome,
} from '../../../../infrastructure/telegram/send-message.js';
import {
  splitMessageBody,
  TELEGRAM_CAPTION_MAX,
  TELEGRAM_MESSAGE_MAX,
  worstOutcome,
} from '../application/message-split.js';
import { placeCaptionEntities } from './caption-markup.js';
import {
  NO_DECORATION,
  appearanceFallbackText,
  decorateAppearance,
  leadingAppearance,
  entitiesWithin,
  keyboardAppearance,
  maskAppearanceMarkers,
  mayCarryCustomEmoji,
  undoHtmlDecoration,
  type AppearanceDecoration,
  type CustomEmojiEntity,
} from '../application/appearance-render.js';
import type { MainMenuKeyboardButton } from '../application/main-menu.js';
import {
  recordRichMessageRefusal,
  RICH_MESSAGES_OFF,
  RICH_SCREEN_LAYOUTS,
  type RichMessageMode,
  type RichMessageSupport,
} from '../application/rich-messages.js';
import {
  editRichMessageBody,
  richBlocksFromText,
  richButtonLayout,
  richMessageBody,
  richTableBlock,
  type RichBlock,
  type RichText,
  plainTableText,
} from '../../../../infrastructure/telegram/rich-message.js';
import type { InlineButtonStyleReader } from '../application/inline-buttons.js';
import {
  APPEARANCE_DECORATION_FAILED_CODE,
  APPEARANCE_DECORATION_OK_CODE,
  appearanceDecorationConditionKey,
} from '../application/appearance-conditions.js';
import type { TelegramMessageEntity } from '../../../../infrastructure/telegram/send-message.js';
import type {
  AppearanceProbeMessage,
  AppearanceProbeResult,
  AppearanceReader,
  CustomerButton,
  CustomerButtonLabel,
  CustomerCaption,
  CustomerMediaEditMessage,
  CustomerMediaGroupMessage,
  CustomerButtonRow,
  CustomerEditMessage,
  CustomerFileMessage,
  CustomerMessage,
  CustomerMessageRef,
  CustomerMessenger,
  CustomerSendConditionReader,
  CustomerSendResult,
} from '../application/ports.js';
import { PHONE_KEYBOARDS } from '../application/ports.js';

/**
 * ONE condition per bot instance: "this bot is not replying to customers".
 *
 * It used to be three codes — `telegram.customer_send_no_bot`,
 * `_unknown` and `_refused` — and all three were deduplicated conditions that
 * nothing ever resolved. An unresolved condition is worse than no condition at
 * all: `operational-event-projector.ts` suppresses an occurrence that is neither
 * new nor reopened, so the FIRST transient Telegram failure opened the row and
 * every later failure through that bot — including a real outage weeks later —
 * was silently folded onto it and announced to nobody.
 *
 * Three codes could not be fixed by adding a recovery, because `recoversCode` is
 * singular and their dedupe key was `${errorCode}:${botInstanceId}` — an
 * unbounded set of keys a recovery cannot enumerate, and one that did not carry
 * its own code, so two codes could collide on one key and the loser would
 * increment a row belonging to the winner.
 *
 * So the operator-facing question is asked once — "are customers getting replies
 * from this bot?" — and the three answers become `reason` in the context, which
 * the recorder rewrites on every occurrence. Severity is fixed at ERROR because
 * a deduplicated row keeps the severity it was first recorded with; of the three
 * it replaces, ERROR is the one that cannot cause a condition to fall under an
 * installation's notification threshold unseen.
 *
 * Reshaping an operational-event code strands every row still open under the old
 * one, which is why CLAUDE.md permits it only in the release that introduced the
 * code. This is that release: all three codes are introduced by this unmerged
 * branch and no installation has a row under any of them.
 */
export const CUSTOMER_SEND_FAILED_CODE = 'telegram.customer_send_failed';

/**
 * The recovery, and deliberately NOT deduplicated.
 *
 * Its whole job is to close the failure row, and a row of its own would need
 * closing in turn — by the next failure, whose one `recoversCode` is already
 * spent. `panel.health.restored` is the same shape for the same reason. It is
 * bounded because it is only written when the condition is actually open, so
 * there is one of these per failure-to-recovery transition and not one per
 * message: a recovery on every successful send would make this table a send log
 * and, deduplicated, would serialise every reply through one locked row.
 */
export const CUSTOMER_SEND_OK_CODE = 'telegram.customer_send_ok';

/**
 * The dedupe key for one bot's failure condition.
 *
 * One function, because the format IS the identity: a recovery that computed it
 * differently from the condition it names would resolve nothing, silently, and
 * leave an open ERROR for a bot that is fine. `panelConditionKey` exists for
 * exactly this reason and records the same lesson.
 */
export function customerSendConditionKey(botInstanceId: BotInstanceId): string {
  return `${CUSTOMER_SEND_FAILED_CODE}:${botInstanceId}`;
}

/**
 * PR #238 review B1: the token condition is its OWN row under the same code.
 *
 * The recorder dedupes by key and, on a repeat, rewrites `context` but never `message` — and
 * `message` is what the dashboard shows. Sharing the generic key meant the token remedy was
 * either never shown (the row already existed from an ordinary refusal) or stuck to every
 * later refusal after the token was replaced. A separate key keeps each row's sentence true
 * for every occurrence it collects; a delivered send recovers both (`recordRecovery`).
 */
export function customerTokenConditionKey(botInstanceId: BotInstanceId): string {
  return `${customerSendConditionKey(botInstanceId)}:token`;
}

/*
 * Premium UI: the decoration-failure condition's codes live in
 * `appearance-conditions.ts` (application), because the appearance service closes the
 * condition too; re-exported here for the callers that learned them from this file.
 */
export {
  APPEARANCE_DECORATION_FAILED_CODE,
  APPEARANCE_DECORATION_OK_CODE,
  appearanceDecorationConditionKey,
};

/**
 * A refusal of a custom-emoji test, as the closed vocabulary the bot row stores.
 *
 * Read from Telegram's description ONCE, here, and never stored: the description can quote
 * a chat id. The custom-emoji wording is matched broadly ("custom emoji", `CUSTOM_EMOJI_…`,
 * "entity"/"entities") because the exact sentence an ineligible bot receives is not
 * documented; a chat the operator never opened with the bot is the other likely refusal
 * and is named as such so the page can say "start the bot first".
 */
/** Every slot's marker, one line, space-separated: the block the probe decorates. */
export const APPEARANCE_PROBE_BLOCK = APPEARANCE_SLOTS.map(appearanceMarker).join(' ');

export function classifyProbeRefusal(description: string): AppearanceTestErrorCode {
  if (/custom.?emoji|CUSTOM_EMOJI|entit(?:y|ies)/i.test(description)) {
    return 'appearance.custom_emoji_refused';
  }
  if (
    chatAccessProblemOf(description) !== null ||
    /chat not found|user not found|PEER_ID_INVALID|USER_ID_INVALID/i.test(description)
  ) {
    return 'appearance.chat_unavailable';
  }
  return 'appearance.telegram_rejected';
}

/**
 * Round T (T2): whether a refusal of a request whose reply keyboard carried
 * `icon_custom_emoji_id` is RELIABLY a custom-emoji eligibility denial — the only answer that
 * may switch the bot's shared custom-emoji capability off (owner rule B5, `OQ-T-API-02`).
 *
 * The probe's own classifier, reused verbatim and not loosened: the refusal's description
 * names custom emoji (or the entities they ride on). A generic 400 — a malformed keyboard, an
 * unknown style, a chat problem, anything else — is not a denial, even when the icon-less
 * retry then lands: the difference between two requests proves the icon was involved, not
 * that this bot may never use one, and the per-bot state is shared with text decoration.
 */
export function isCustomEmojiDenial(errorMessage: string): boolean {
  return classifyProbeRefusal(errorMessage) === 'appearance.custom_emoji_refused';
}

/**
 * Round T (T2): the main menu's rows on the wire, for ONE sending bot.
 *
 * `text` is the rendered label, unaltered — it is what a tap sends back and what the runtime
 * routes by. `default` is no style. An icon is set only when the button names a slot AND the
 * decoration — `decorationFor(scope, sendingBot)`, which is `NO_DECORATION` unless THIS bot's
 * last test answered `SENT` — holds a custom emoji for that slot. A tenant's configuration
 * never implies every bot: the eligibility is the sending bot's.
 */
export function replyKeyboardFor(
  rows: readonly (readonly MainMenuKeyboardButton[])[],
  decoration: AppearanceDecoration,
): TelegramReplyKeyboardButton[][] {
  const keyboard = keyboardAppearance(decoration);
  const icons = keyboard.customEmoji;
  return rows.map((row) =>
    row.map((button) => {
      const icon =
        button.directIcon === undefined
          ? button.iconSlot === null
            ? undefined
            : icons.get(button.iconSlot)
          : mayCarryCustomEmoji(keyboard)
            ? button.directIcon.id
            : undefined;
      return {
        text:
          button.directIcon === undefined
            ? button.text
            : buttonEmojiLabel(button.text, button.directIcon, icon !== undefined),
        ...(button.style === 'default' ? {} : { style: button.style }),
        ...(icon === undefined ? {} : { iconCustomEmojiId: icon }),
      };
    }),
  );
}

/** The same rows with every icon removed and every label and style kept: the one retry's keyboard. */
export function withoutKeyboardIcons(
  rows: readonly (readonly TelegramReplyKeyboardButton[])[],
): TelegramReplyKeyboardButton[][] {
  return rows.map((row) =>
    row.map((button) => ({
      text: button.text,
      ...(button.style === undefined ? {} : { style: button.style }),
    })),
  );
}

/** A button's row, as a spreadable fragment, so `exactOptionalPropertyTypes` stays satisfied. */
function rowOf(button: { readonly row?: CustomerButtonRow }): { row?: number } {
  return button.row === undefined ? {} : { row: button.row };
}

/**
 * Which kind of button icon a request carried — what decides what a refusal of it may teach
 * the bot's shared custom-emoji state (owner rule B5, review B1 of PR #215).
 *
 * - `SLOT`: reply-keyboard icons resolved from the tenant's appearance slots — the same custom
 *   emoji the appearance probe proved this bot may send. A refusal that names custom emoji is
 *   reliably an eligibility denial.
 * - `RAW`: inline-button icons an operator typed as ids (`bot.inline_button_icons`), checked
 *   for shape only and NEVER proven by the probe. A refusal naming custom emoji may just be a
 *   wrong id, so it never switches the bot off: that would turn every decoration of the bot off
 *   for one mistyped id, and the probe (which does not send these ids) would turn it back on,
 *   for ever.
 */
type IconSource =
  | false
  | { readonly kind: 'SLOT' }
  | {
      readonly kind: 'RAW';
      readonly keys: readonly string[];
      /** Phase 2 Item 2: the categories whose OWN `before` (`bot.category_icons`) was drawn. */
      readonly categories: readonly string[];
      readonly reply?: true;
    };

/**
 * The registry keys whose button went out with an icon, and the categories whose own icon
 * went out: what the operator is told to check.
 */
function rawIconSource(
  input: readonly CustomerButton[],
  labelled: readonly TelegramButton[],
  categories: readonly string[] = [],
): IconSource {
  if (!buttonsHaveIcons(labelled)) return false;
  const keys = input.flatMap((button, index) =>
    button.inline !== undefined && labelled[index]?.iconCustomEmojiId !== undefined
      ? [button.inline]
      : [],
  );
  return { kind: 'RAW', keys, categories };
}

/** Why a reply did not certainly reach the customer. Context, never a code. */
/**
 * D3 (roadmap, Telegram robustness): `TOKEN_REJECTED` is a REFUSED whose code is Telegram's
 * 401 — the stored token was revoked or reissued in BotFather. Same condition, same dedupe
 * key; a different sentence, because its remedy is the Web Admin token replacement and not
 * anything about the customer's chat.
 */
const NOTIFICATION_KIND_OF_TEMPLATE: ReadonlyMap<string, string> = new Map(
  Object.entries(CUSTOMER_NOTIFICATION_TEMPLATES).map(([kind, key]) => [key, kind]),
);

/** The customer notification kind whose frozen sentence this template is, or null. */
export function notificationKindOf(templateKey: string): string | null {
  return NOTIFICATION_KIND_OF_TEMPLATE.get(templateKey) ?? null;
}

type SendFailureReason = 'NO_BOT' | 'UNCERTAIN' | 'NOT_SENT' | 'REFUSED' | 'TOKEN_REJECTED';

/**
 * Telegram's answers to a token it does not accept: 401 for a revoked or unknown token, and
 * 404 for a token path it does not recognise at all (a malformed token — every method this
 * file calls exists, so a 404 is never "no such method"). The broadcast lane reads the same
 * two as `BOT_UNAVAILABLE`. `OQ-TG-07` records the 404 half as evidence-limited.
 */
export const TELEGRAM_TOKEN_REJECTED_CODES: readonly string[] = [
  'telegram.rejected.401',
  'telegram.rejected.404',
];

/** What the customer is told about a send, and what the operator's log is told. */
interface ClassifiedOutcome {
  readonly sent: CustomerSendResult;
  readonly errorCode: string | null;
  readonly transportObservation?: Readonly<Record<string, unknown>>;
}

/** Match explicit private-chat refusals. An ambiguous 403 can still be a bot failure. */
function isUnavailableRecipient(result: TelegramSendOutcome): boolean {
  if (result.outcome !== 'FAILED_PERMANENT') return false;
  const reason = result.errorMessage.trim();
  return (
    (result.errorCode === 'telegram.rejected.403' &&
      /^(?:Forbidden:\s*)?(?:bot was blocked by the user|user is deactivated|bot can't initiate conversation with a user)$/iu.test(
        reason,
      )) ||
    (result.errorCode === 'telegram.rejected.400' &&
      /^(?:Bad Request:\s*)?(?:chat not found|user not found)$/iu.test(reason))
  );
}

/**
 * A caption as it goes on the wire, and the same caption with its decoration undone —
 * the one retry a refused decorated send is allowed (`deliverDecorated`).
 */
interface RenderedCaption {
  readonly caption: string;
  readonly html: boolean;
  readonly entities: readonly TelegramMessageEntity[];
  readonly decorated: boolean;
  readonly fallback: {
    readonly caption: string;
    readonly entities: readonly TelegramMessageEntity[];
  };
}

/**
 * A URL button's link: `https://` or `tg://`, and the ORIGINAL string, unchanged.
 *
 * Refused rather than sent: an `http://` link to a subscription is the credential over
 * plaintext, and a scheme Telegram does not open is a button that does nothing when
 * tapped — which no test asserting "the button is there" would catch. The string is
 * returned as given rather than as `URL.href`, because the parser normalises — a
 * trailing slash, percent-encoding, case in the host — and a subscription URL that
 * arrives at the client one byte different from the one in the message is two
 * subscriptions.
 */
function validatedButtonUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw errors.validation(
      MESSAGING_ERROR_CODES.BUTTON_URL_INVALID,
      'A URL button needs a valid URL.',
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'tg:') {
    throw errors.validation(
      MESSAGING_ERROR_CODES.BUTTON_URL_SCHEME,
      'A URL button opens https:// or tg:// and nothing else.',
      { scheme: parsed.protocol },
    );
  }
  return url;
}

/**
 * What this needs in order to turn a template key into bytes on the wire.
 *
 * Two narrow ports rather than the template service and the tenant repository, so this
 * cannot acquire the ability to read anything else. The renderer is the tenant's — an
 * override matters most in exactly the messages a customer reads.
 */
export interface CustomerTemplateRenderer {
  /**
   * The tenant's rendered text, raw values in and a string out.
   *
   * The signature is the existing `TemplateResolver.render`, deliberately unchanged: it
   * validates the values against the key's declaration on the way out, so a missing
   * required token throws here rather than sending a customer a literal `{token}`. That
   * check is the one the legacy system does not have.
   */
  render(scope: ScopeContext, key: TemplateKey, values: TemplateValues): Promise<string>;
  /**
   * B2: a WHOLE customer message, with the RIGHT-TO-LEFT MARK at the start of each Persian line
   * that would otherwise be drawn left-aligned (`TemplateResolver.renderMessage`). Absent in a
   * stand-in, which sends the plain rendering.
   */
  renderMessage?(scope: ScopeContext, key: TemplateKey, values: TemplateValues): Promise<string>;
  /**
   * R4 PR-F (F6): the same rendering with every date value wrapped in the instant marks, for
   * a rich message's `date_time` texts (`TemplateResolver.renderWithInstants`). Absent in a
   * stand-in, whose rich messages then carry the dates as plain text.
   */
  renderWithInstants?(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
  ): Promise<{ readonly text: string; readonly marked: string }>;
}

export interface BotInstanceTokenSource {
  /** The decrypted token for ONE bot instance, or null when it is gone or disabled. */
  tokenForBotInstance(scope: ScopeContext, botInstanceId: BotInstanceId): Promise<string | null>;
}

/**
 * Customer-facing Telegram, for real.
 *
 * Everything about the HTTP call comes from `telegramSend`, the one implementation, so
 * this file holds only what is specific to talking to a customer:
 *
 * - the token is the one belonging to the bot the customer WROTE to, never "the
 *   tenant's active bot";
 * - the text comes from the tenant's rendered template, never a literal;
 * - a failure is returned rather than thrown, and an UNKNOWN outcome is recorded as an
 *   operational event so somebody can see it — without retrying, because a retried
 *   customer message is either noise or a contradiction.
 */
export class TelegramCustomerMessenger implements CustomerMessenger {
  /**
   * Phase 2 Item 2: for a keyboard `labelButtons` returned, the categories whose OWN premium
   * icon (`bot.category_icons.before`) it carries — so a refusal names them to the operator.
   * Keyed by the returned array, so it lives exactly as long as that keyboard.
   */
  private readonly keyboardSources = new WeakMap<
    readonly TelegramButton[],
    { readonly buttons: readonly CustomerButton[]; readonly categories: string[] }
  >();

  private keyboardIconSource(labelled: readonly TelegramButton[]): IconSource {
    const source = this.keyboardSources.get(labelled);
    return source === undefined
      ? false
      : rawIconSource(source.buttons, labelled, source.categories);
  }

  constructor(
    private readonly templates: CustomerTemplateRenderer,
    private readonly bots: BotInstanceTokenSource,
    private readonly opsLog: OperationalEventRecorder,
    private readonly conditions: CustomerSendConditionReader,
    private readonly apiBaseUrl: string,
    private readonly timeoutMs: number,
    /**
     * R1: the tenant's own main menu — its arrangement, its switches and its labels
     * (`MainMenuLayout`). Absent only in a stand-in, which draws the default keyboard's
     * ungated buttons from the shared catalogue, as every keyboard was drawn before R1.
     * Round T: read through `keyboardFor`, so a published layout's styles and icon slots
     * reach the wire; the legacy path answers `default` and no slot for every button.
     */
    private readonly menu?: {
      keyboardFor(
        scope: ScopeContext,
        options?: {
          readonly botInstanceId?: string;
          readonly resolveAdmin?: () => Promise<boolean>;
          readonly customerChatId?: string;
        },
      ): Promise<readonly (readonly MainMenuKeyboardButton[])[]>;
    },
    /**
     * Premium UI: what a bot may decorate its messages with. Absent in a stand-in, which
     * draws every marker as its fallback emoji — exactly what a bot that never proved its
     * eligibility gets.
     */
    private readonly appearance?: AppearanceReader,
    /**
     * Owner spec §6: the tenant's inline-button styles (`bot.inline_buttons`). Absent in a
     * stand-in, which draws every registry button with its default — no style on the wire.
     */
    private readonly inlineStyles?: InlineButtonStyleReader,
    /**
     * Roadmap D4: where best-effort bookkeeping failures go — an eligibility read that fell
     * back to no decoration, or a condition write after a DELIVERED send. Absent in a
     * stand-in, which drops them.
     */
    private readonly logger?: {
      warn(context: Record<string, unknown>, message: string): void;
    },
    /**
     * R4 PR-F: the tenant's rich-message switches and the clock of the refusal window.
     * Absent in a stand-in, which sends every screen exactly as before.
     */
    private readonly rich?: RichMessageSupport,
    /**
     * B3: the tenant's `persistent_bottom_menu` flag. ON keeps the main menu's reply keyboard
     * `is_persistent` (it pops back after a customer hides it); OFF (the default) sends it
     * non-persistent, reachable from the keyboard button beside the input field. Absent in a
     * stand-in, which keeps the keyboard persistent as it always was. The phone-number
     * keyboards are a gate, not the menu, and stay persistent whatever this says.
     */
    private readonly persistentMenu?: {
      enabled(scope: ScopeContext): Promise<boolean>;
    },
    private readonly mainMenuAdmin?: (
      scope: TenantContext,
      telegramUserId: string,
    ) => Promise<boolean>,
  ) {}

  /**
   * Roadmap D4: work that must never decide a send's outcome. Telegram's answer decides it;
   * a failed eligibility read, refusal record or recovery record is logged and swallowed, so
   * a message Telegram DELIVERED is never turned into an exception — which a caller could
   * read as "not sent" and repeat.
   */
  private async bestEffort<T>(
    what: string,
    fallback: T,
    work: () => Promise<T>,
    context: Record<string, unknown> = {},
  ): Promise<T> {
    try {
      return await work();
    } catch (error: unknown) {
      // The name and, for a database error, its SQLSTATE — never the message, which can
      // quote a value. Review N3: `name` alone was usually just "Error".
      const code = (error as { code?: unknown } | null)?.code;
      this.logger?.warn(
        {
          ...context,
          err: error instanceof Error ? error.name : 'unknown',
          ...(typeof code === 'string' ? { code } : {}),
        },
        `customer messenger: could not ${what}`,
      );
      return fallback;
    }
  }

  /** B2: a whole customer message (marks and all) when the renderer offers it, else plain. */
  private messageText(
    scope: ScopeContext,
    key: TemplateKey,
    values: TemplateValues,
  ): Promise<string> {
    return this.templates.renderMessage === undefined
      ? this.templates.render(scope, key, values)
      : this.templates.renderMessage(scope, key, values);
  }

  async send(scope: TenantContext, message: CustomerMessage): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) {
      // Not an exception: a bot an operator disabled between the update arriving and
      // the reply being sent is an ordinary race, and the customer's arrival is already
      // committed. Recorded so the operator can see that replies are going nowhere.
      await this.recordFailure(scope, message, 'NO_BOT', null);
      return { outcome: 'REFUSED' };
    }

    // R5C-2 B2: a hand-written table reads as plain lines wherever it is not sent as a rich table.
    const text = plainTableText(await this.messageText(scope, message.templateKey, message.values));
    /*
     * The FORMAT is a property of the key, read from the frozen catalogue.
     *
     * Not a flag the caller passes. `templates.ts` declares the format per key precisely
     * so that values interpolated into a `TELEGRAM_HTML` template are escaped and those
     * in a `PLAIN_TEXT` one are not — and a caller-supplied flag would let one call site
     * send a subscription URL as plain text, or a Persian greeting as unescaped HTML.
     */
    const html = templateDefinition(message.templateKey).format === 'TELEGRAM_HTML';
    /*
     * Button labels are rendered HERE, through the same resolver as the message.
     *
     * A `TEMPLATE` label is the tenant's catalogue text; a `TEXT` label is the tenant's
     * own data — a product title — and its price is formatted with the SHARED
     * `formatMoney`, so an amount on a button and the same amount in the message it
     * belongs to cannot be written two different ways.
     */
    /*
     * Round T (T2): the decoration is the SENDING bot's (`decorationFor`), read once for the
     * text, the reply keyboard's icons AND (Phase 2 Item 3) the inline buttons' icons, so one
     * per-bot eligibility answers all three and a second bot of the same tenant that never
     * passed its test draws no icon.
     */
    const decoration = await this.decorationFor(scope, message.botInstanceId);
    const buttons = await this.labelButtons(
      scope,
      message.botInstanceId,
      message.buttons ?? [],
      decoration,
    );
    const plainButtons = withoutButtonIcons(buttons);
    const { keyboard, plainKeyboard, persistentKeyboard, hasIcon, raw } = await this.replyKeyboards(
      scope,
      message,
      decoration,
    );
    /*
     * Only a keyboard that REACHES the wire counts: `textMessageBody` gives inline buttons
     * precedence and drops the reply keyboard, so with inline buttons no icon is sent, and
     * counting one would retry an undecorated refusal and misread a decorated-text one as an
     * icon failure (PR #135 review).
     */
    const keyboardHasIcon = buttons.length === 0 && hasIcon;
    const rawReply = keyboardHasIcon && raw;
    // Phase 2 Item 3: an inline keyboard (which wins the reply_markup) carrying an icon.
    const inlineHasIcon = buttonsHaveIcons(buttons);
    /*
     * A body over Telegram's bound goes as SEVERAL messages, in order, cut by
     * `splitMessageBody` — between paragraphs, then lines, then characters. Telegram
     * refuses a long message outright rather than cutting it, so before this a long
     * list of services was a 400 and a customer with no answer at all.
     *
     * The buttons and the keyboard ride on the LAST part only. A keyboard under the
     * first of three parts is a keyboard under a message the customer has not finished
     * reading, and the same keyboard under every part is three ways to tap one thing.
     *
     * The sequence STOPS at the first part that did not certainly arrive, and the
     * answer is the WORST outcome seen (`worstOutcome`). Sending part three after part
     * two is UNKNOWN gives a customer the end of a message whose middle may be missing,
     * and sending anything after a 429 is a request Telegram has just said it would
     * refuse. A body within the bound — including an empty one, which Telegram refuses
     * and which is reported as it always was — is one part and takes the same path.
     */
    /*
     * Premium UI (`appearance-render.ts`): the body is cut with its `{icon:…}` markers
     * MASKED — one atomic stand-in each, never wider than the emoji it becomes — and each
     * part is decorated on its own after the cut. So a marker is never split, the bound is
     * measured on what Telegram counts ("characters after entities parsing", never the
     * `<tg-emoji>` tags a decoration adds), and every entity's offset is relative to the
     * part it is sent in. A part Telegram refuses with its decoration is re-sent once
     * without (`deliverDecorated`), and every later part is rendered with NO decoration at
     * all — tags and entities alike (Codex, PR #121, findings 1 and 2).
     */
    const format = templateDefinition(message.templateKey).format;
    const { masked, restore, extraUnits } = maskAppearanceMarkers(text);
    // A masked marker is two units and a valid fallback at most four. Reserve the exact
    // excess when small; a half-sized masked part also bounds any number of long fallbacks.
    const partLimit = Math.max(TELEGRAM_MESSAGE_MAX / 2, TELEGRAM_MESSAGE_MAX - extraUnits);
    const parts = masked.length <= partLimit ? [masked] : splitMessageBody(masked, partLimit);
    const sequence = parts.length === 0 ? [masked] : parts;
    let worst: ClassifiedOutcome = { sent: { outcome: 'DELIVERED' }, errorCode: null };
    // R2: the id of the part that carries the keyboard, so a later turn can edit it.
    let lastMessageId: number | null = null;
    let decorationRefused = false;
    /*
     * R4 PR-F (F1): a ONE-part screen with inline buttons and no reply keyboard is offered to
     * Telegram as a rich message first, when the tenant has «دکمه‌های داخل پیام» on. Its
     * answer is the message's answer — except a definite refusal, after which the screen is
     * sent below EXACTLY as it is with the switch off, once (`richSend`). With the switch off
     * `richSend` makes no request and this loop is the only path, byte for byte as before.
     */
    const richAnswer =
      buttons.length > 0 && message.keyboard === undefined && sequence.length === 1
        ? await this.richSend(scope, message, token, buttons, decoration)
        : null;
    if (richAnswer !== null) {
      if (richAnswer.outcome === 'SUCCEEDED') lastMessageId = richAnswer.messageId;
      worst = this.classify(richAnswer);
    }
    for (const [index, maskedPart] of (richAnswer === null ? sequence : []).entries()) {
      const last = index === sequence.length - 1;
      const decorated = decorateAppearance(
        restore(maskedPart),
        format,
        decorationRefused ? NO_DECORATION : decoration,
      );
      const part = decorated.text;
      const entities = decorated.entities;
      const plainText = html ? undoHtmlDecoration(part) : part;
      /*
       * Round T (T2): the keyboard rides on the last part only, and its icons go with the
       * decoration — a part after a refused decoration carries none. So an iconed keyboard
       * makes the part DECORATED, and the one undecorated retry below covers it: the plain
       * request strips the entities, the tags AND the icons, and keeps every label and style.
       */
      const iconed: IconSource =
        !last || decorationRefused
          ? false
          : keyboardHasIcon
            ? rawReply
              ? { kind: 'RAW', reply: true, keys: [], categories: [] }
              : { kind: 'SLOT' }
            : inlineHasIcon
              ? this.keyboardIconSource(buttons)
              : false;
      const partKeyboard = (plain: boolean) =>
        plain || decorationRefused ? plainKeyboard : keyboard;
      const request = (plain: boolean): TelegramRequest => {
        const rows = partKeyboard(plain);
        return {
          token,
          apiBaseUrl: this.apiBaseUrl,
          timeoutMs: this.timeoutMs,
          body: textMessageBody({
            chatId: message.chatId,
            text: plain ? plainText : part,
            html,
            entities: plain ? [] : entities,
            ...(index === 0 && message.replyToMessageId !== undefined
              ? { replyToMessageId: message.replyToMessageId }
              : {}),
            ...(last
              ? {
                  buttons: plain || decorationRefused ? plainButtons : buttons,
                  ...(rows === undefined ? {} : { keyboard: rows, persistentKeyboard }),
                }
              : {}),
          }),
        };
      };
      const attempt = await this.deliverDecorated(
        scope,
        message,
        decorated.decorated > 0,
        request,
        iconed,
      );
      if (attempt.decorationRefused) decorationRefused = true;
      const raw = attempt.raw;
      if (last && raw.outcome === 'SUCCEEDED') lastMessageId = raw.messageId;
      const answer = afterPart(index, this.classify(raw));
      if (worstOutcome(worst.sent.outcome, answer.sent.outcome) !== worst.sent.outcome) {
        worst = answer;
      }
      if (answer.sent.outcome !== 'DELIVERED') break;
    }

    if (worst.sent.outcome === 'DELIVERED') {
      await this.recordRecovery(scope, message.botInstanceId);
      return lastMessageId === null ? worst.sent : { ...worst.sent, messageId: lastMessageId };
    }
    /*
     * A rate limit is NOT recorded as a failure condition. It is this installation
     * being asked to slow down, not a bot whose replies are going nowhere, and opening
     * the operator condition for it would cry wolf on every busy minute. `classify`
     * carries the rest of the argument.
     */
    if (worst.sent.outcome === 'RATE_LIMITED' || worst.sent.reason === 'RECIPIENT_UNAVAILABLE') {
      return worst.sent;
    }
    await this.recordFailure(
      scope,
      message,
      worst.sent.outcome === 'UNKNOWN'
        ? worst.sent.neverSent === true
          ? 'NOT_SENT'
          : 'UNCERTAIN'
        : worst.errorCode !== null && TELEGRAM_TOKEN_REJECTED_CODES.includes(worst.errorCode)
          ? 'TOKEN_REJECTED'
          : 'REFUSED',
      worst.errorCode,
      worst.transportObservation,
    );
    return worst.sent;
  }

  /**
   * ONE reading of the transport's answer, for `send` and `sendFile` alike.
   *
   * A RATE LIMIT is its own answer, and separating it is the fix ADR 0030 §2 decides.
   * `telegramSend` groups a 429 with a timeout and a 5xx as `FAILED_RETRYABLE`, and this
   * file used to collapse all three into `UNKNOWN`. For a timeout and a 5xx that is
   * right: Telegram may have processed the request. For a 429 it is not — the request
   * was DECLINED, nothing was sent, and the response says when to return. The
   * consequence of the old grouping is measured in `docs/phase4h-audit.md` §6b: `UNKNOWN`
   * becomes `UNCONFIRMED`, which the delivery sweep never re-claims, so one rate limit
   * withheld a paid customer's subscription link until a person noticed.
   *
   * The 429 is recognised by its CODE, not by the presence of `retry_after`. Telegram may
   * omit that number, and `sendFile` used to read its absence as UNKNOWN — a declined
   * upload filed as one that may have arrived. The container promises the receipt push
   * "one 429 classification"; this is it.
   *
   * A retryable failure that is not a 429 is UNCERTAIN, not REFUSED. Every one of those
   * means Telegram may have delivered the message: for a queue that is a reason to try
   * again, for a customer reply it is a reason NOT to, because the customer would see it
   * twice. The distinction is preserved in the outcome and in the event's context.
   */
  private classify(result: TelegramSendOutcome): ClassifiedOutcome {
    if (result.outcome === 'SUCCEEDED') return { sent: { outcome: 'DELIVERED' }, errorCode: null };
    if (result.outcome === 'FAILED_RETRYABLE' && result.errorCode === 'telegram.rate_limited') {
      return {
        sent: {
          outcome: 'RATE_LIMITED',
          ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
        },
        errorCode: result.errorCode,
      };
    }
    return {
      sent: {
        outcome: result.outcome === 'FAILED_RETRYABLE' ? 'UNKNOWN' : 'REFUSED',
        ...(isUnavailableRecipient(result) ? { reason: 'RECIPIENT_UNAVAILABLE' } : {}),
        ...(result.outcome === 'FAILED_RETRYABLE' &&
        result.transportObservation?.neverConnected === true
          ? { neverSent: true as const }
          : {}),
      },
      errorCode: result.errorCode,
      ...(result.outcome === 'FAILED_RETRYABLE' && result.transportObservation !== undefined
        ? { transportObservation: { ...result.transportObservation } }
        : {}),
    };
  }

  private classifyEdit(result: TelegramSendOutcome): CustomerSendResult {
    if (isMessageNotModified(result)) return { outcome: 'DELIVERED' };
    const sent = this.classify(result).sent;
    return sent.outcome === 'REFUSED' && sent.reason === undefined
      ? { outcome: 'REFUSED', reason: 'NOT_EDITABLE' }
      : sent;
  }

  /**
   * Opens or re-opens the one condition for this bot.
   *
   * The reason and the Telegram error code go in the CONTEXT, which the recorder
   * rewrites on every occurrence, so an operator reading the open row sees why it
   * failed most recently. They are deliberately not in the dedupe key: a dedupe
   * key is a durable column and a 4xx description can quote a chat id, and a key
   * that varies per error is a key a recovery cannot name.
   */
  /**
   * The persistent keyboard one message sets, as this tenant has it, in both forms: with its
   * icons, and without them for the one undecorated retry. Shared by `send` and `sendFile`.
   */
  private async replyKeyboards(
    scope: TenantContext,
    message: Pick<CustomerMessage, 'keyboard' | 'chatId' | 'botInstanceId'>,
    decoration: Awaited<ReturnType<TelegramCustomerMessenger['decorationFor']>>,
  ) {
    /*
     * The main menu, as this tenant has it (R1).
     *
     * Until R1 its labels came from the SHARED catalogue, because the four labels were
     * ROUTES and a per-tenant label could be renamed into a string nothing routed. Now the
     * labels are the tenant's AND the route table the runtime matches a tap against is
     * built from the same rendering (`MainMenuLayout.routesFor`), so a renamed button
     * routes under its new name. The stand-in fallback draws only the ungated buttons: a
     * gated one without its flag or trial offer read would be a promise nobody checked.
     */
    const customerRows: readonly (readonly MainMenuKeyboardButton[])[] | undefined =
      message.keyboard === undefined || PHONE_KEYBOARDS.has(message.keyboard)
        ? undefined
        : this.menu !== undefined
          ? // R10 D2: the SENDING bot decides which custom buttons it draws.
            await this.menu.keyboardFor(scope, {
              botInstanceId: message.botInstanceId,
              customerChatId: message.chatId,
              resolveAdmin: () =>
                this.bestEffort(
                  'resolve the menu audience',
                  false,
                  () => this.mainMenuAdmin?.(scope, message.chatId) ?? Promise.resolve(false),
                ),
            })
          : packMainMenuRows(
              MAIN_MENU_BUTTONS.filter(
                (button) =>
                  button.defaultEnabled !== false &&
                  button.defaultAudience !== 'ADMINS_ONLY' &&
                  !mainMenuButtonIsGated(button),
              ),
            ).map((row) =>
              row.map((button) => ({
                text: CATALOGUE_FA[button.label],
                style: 'default' as const,
                iconSlot: null,
              })),
            );
    const iconKeyboard =
      customerRows === undefined ? undefined : replyKeyboardFor(customerRows, decoration);
    /*
     * The admin row is APPENDED to the customer rows rather than replacing them.
     *
     * An administrator is also a customer of this bot — the Mirza research confirms the
     * two concepts are independent, and the same person buys a service and reviews a
     * receipt — so taking the catalogue away from them to make room for a panel would
     * be a worse keyboard, not a more secure one.
     */
    const withAdminRow = (rows: TelegramReplyKeyboardButton[][]) =>
      message.keyboard === 'MAIN_MENU_ADMIN'
        ? [...rows, [{ text: CATALOGUE_FA[ADMIN_MENU_BUTTON.label] }]]
        : rows;
    // The admin row is unstyled and carries no icon, in both versions.
    /*
     * R11 B7: the phone prompt's keyboard — Telegram's contact button over the cancel label,
     * both from the shared catalogue, no style and no icon (so the plain retry is the same).
     */
    const share: TelegramReplyKeyboardButton = {
      text: CATALOGUE_FA['bot.phone.share_button'],
      requestContact: true,
    };
    const phoneRows: TelegramReplyKeyboardButton[][] | undefined =
      message.keyboard === 'PHONE_REQUEST'
        ? [[share], [{ text: CATALOGUE_FA['bot.phone.cancel_button'] }]]
        : // NEXA v095 PR-4 A: the mandatory gate — the contact button alone.
          message.keyboard === 'PHONE_REQUIRED'
          ? [[share]]
          : // NEXA v095 PR-4 C: a route that needs a verified number, or another route.
            message.keyboard === 'PHONE_REQUEST_GATEWAY'
            ? [[share], [{ text: CATALOGUE_FA['bot.phone.other_gateway_button'] }]]
            : undefined;
    const persistentKeyboard =
      phoneRows !== undefined || this.persistentMenu === undefined
        ? true
        : await this.bestEffort('read the persistent-menu flag', false, () =>
            this.persistentMenu!.enabled(scope),
          );
    const keyboard =
      phoneRows ?? (iconKeyboard === undefined ? undefined : withAdminRow(iconKeyboard));
    const plainKeyboard =
      phoneRows ??
      (customerRows === undefined
        ? undefined
        : withAdminRow(replyKeyboardFor(customerRows, NO_DECORATION)));
    const hasIcon =
      keyboard?.some((row) => row.some((button) => button.iconCustomEmojiId !== undefined)) ??
      false;
    const raw =
      hasIcon &&
      customerRows?.some((row, at) =>
        row.some(
          (button, index) =>
            button.directIcon !== undefined &&
            iconKeyboard?.[at]?.[index]?.iconCustomEmojiId === button.directIcon.id,
        ),
      ) === true;
    return { keyboard, plainKeyboard, persistentKeyboard, hasIcon, raw };
  }

  /**
   * Re-sends a file this installation already holds, by `file_id` (Phase 5T).
   *
   * No bytes and no URL. A `file_id` is Telegram's own handle, scoped to the bot that
   * received the upload, so the media reaches a reviewer without this process
   * downloading it and without the token appearing anywhere but the request itself —
   * which is why `botInstanceId` is required rather than resolved to "the tenant's
   * active bot": the wrong token answers "file not found" for a receipt that exists.
   *
   * `sendPhoto` and `sendDocument` are the two methods, matching the two kinds
   * `PAYMENT_RECEIPT_KINDS` admits. The method is NAMED rather than hard-coded in
   * `telegramSend`, exactly as its own docblock anticipated.
   *
   * A CAPTION and BUTTONS when the caller supplies them (Payment File 02 §10): the first
   * receipt of a review carries the facts and the decisions, so the reviewer reads one
   * message rather than an image and a separate text that can scroll apart. The caption is
   * rendered from its template here, with the key's own format — exactly as `send` does —
   * and the labels through the same `labelButtons`.
   */
  async sendFile(scope: TenantContext, message: CustomerFileMessage): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };

    const rendered =
      message.caption === undefined
        ? undefined
        : await this.renderCaption(scope, message.caption, message.botInstanceId);
    const caption = rendered?.caption;
    const html = rendered?.html === true;
    /*
     * An HTML caption over Telegram's bound is refused HERE, with a reason, before a
     * request is spent. It cannot be cut: a cut can split a tag or an entity, and the
     * parse error that produces is the same 400 as the length. A plain-text caption is
     * still cut with a visible ellipsis by `boundCaption` in the body builders, which
     * the receipt review's note was sized around. The caller decides the arrangement —
     * typically the file bare and the text as its own message, which `send` will split.
     */
    if (
      caption !== undefined &&
      (html || message.captionWhole === true) &&
      caption.length > TELEGRAM_CAPTION_MAX
    ) {
      return { outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' };
    }
    const decoration = await this.decorationFor(scope, message.botInstanceId);
    const buttons = await this.labelButtons(
      scope,
      message.botInstanceId,
      message.buttons ?? [],
      decoration,
    );
    const under =
      message.keyboard === undefined || buttons.length > 0
        ? null
        : await this.replyKeyboards(scope, message, decoration);
    // Phase 2 Item 3: an iconed keyboard owes the same one icon-less retry as a decoration.
    const iconed: IconSource =
      under?.hasIcon === true
        ? under.raw
          ? { kind: 'RAW', reply: true, keys: [], categories: [] }
          : { kind: 'SLOT' }
        : this.keyboardIconSource(buttons);

    const method =
      message.kind === 'PHOTO'
        ? 'sendPhoto'
        : message.kind === 'VIDEO'
          ? 'sendVideo'
          : message.kind === 'ANIMATION'
            ? 'sendAnimation'
            : 'sendDocument';
    const keyboardUnder = (plain: boolean) => {
      const rows = plain ? under?.plainKeyboard : under?.keyboard;
      return rows === undefined || under === null
        ? {}
        : { keyboard: rows, persistentKeyboard: under.persistentKeyboard };
    };
    const content = (plain: boolean) => {
      const wire = plain ? rendered?.fallback : rendered;
      return {
        chatId: message.chatId,
        kind: message.kind,
        ...(wire === undefined ? {} : { caption: wire.caption, html }),
        ...(wire === undefined || wire.entities.length === 0
          ? {}
          : { captionEntities: wire.entities }),
        buttons: plain ? withoutButtonIcons(buttons) : buttons,
        ...keyboardUnder(plain),
      };
    };
    /*
     * The two sources are two request shapes and ONE transport call. A `file_id` is a
     * JSON body exactly as before; bytes go up as multipart, and `telegramSend` gives
     * both the same timeout, the same redirect refusal and the same outcome taxonomy.
     */
    const request = (plain: boolean): TelegramRequest =>
      message.source.kind === 'FILE_ID'
        ? {
            token,
            apiBaseUrl: this.apiBaseUrl,
            timeoutMs: this.timeoutMs,
            method,
            body: fileMessageBody({ ...content(plain), fileId: message.source.fileId }),
          }
        : {
            token,
            apiBaseUrl: this.apiBaseUrl,
            timeoutMs: this.timeoutMs,
            method,
            multipart: fileUploadBody({
              ...content(plain),
              bytes: message.source.bytes,
              fileName: message.source.fileName,
              mimeType: message.source.mimeType,
            }),
          };

    /*
     * The outcomes are read by the same `classify` as `send`, and NOTHING here opens
     * the send-failure condition: this is evidence beside a message that already
     * arrived, and a failed re-send must not make an operator's "the bot is not
     * replying" alarm fire for a bot that is replying.
     */
    const { raw: outcome } = await this.deliverDecorated(
      scope,
      {
        botInstanceId: message.botInstanceId,
        ...(message.caption === undefined ? {} : { templateKey: message.caption.templateKey }),
      },
      rendered?.decorated === true,
      request,
      iconed,
    );
    const sent = this.classify(outcome).sent;
    if (outcome.outcome !== 'SUCCEEDED') return sent;
    // HF-A7: the handle Telegram gave the delivered file, so an upload's bytes can be let go.
    // R2: and the message's own id, so a decision can later edit its caption in place.
    return {
      ...sent,
      ...(outcome.file === undefined ? {} : { file: outcome.file }),
      ...(outcome.messageId === null ? {} : { messageId: outcome.messageId }),
    };
  }

  /**
   * Round N (F2): an album of uploaded files — the connection files a panel built — as ONE
   * `sendMediaGroup`. Each item's caption is rendered from its template like `sendFile`'s,
   * with the provider's formatting placed as entities (`renderCaption`). Telegram delivers an
   * album whole or not at all, so the outcome is one outcome, read by the same `classify`;
   * like `sendFile`, nothing here opens the send-failure condition.
   */
  async sendMediaGroup(
    scope: TenantContext,
    message: CustomerMediaGroupMessage,
  ): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    const rendered: (RenderedCaption | undefined)[] = [];
    for (const item of message.items) {
      const one =
        item.caption === undefined
          ? undefined
          : await this.renderCaption(scope, item.caption, message.botInstanceId);
      // An album carries no parse mode per item here: an HTML caption is refused, not sent raw.
      if (one !== undefined && one.html) return { outcome: 'REFUSED' };
      rendered.push(one);
    }
    const items = (plain: boolean) =>
      message.items.map((item, index) => {
        const one = rendered[index];
        const wire = plain ? one?.fallback : one;
        return {
          kind: item.kind,
          bytes: item.source.bytes,
          fileName: item.source.fileName,
          mimeType: item.source.mimeType,
          ...(wire === undefined ? {} : { caption: wire.caption }),
          ...(wire === undefined || wire.entities.length === 0
            ? {}
            : { captionEntities: wire.entities }),
        };
      });
    const { raw: outcome } = await this.deliverDecorated(
      scope,
      { botInstanceId: message.botInstanceId },
      rendered.some((one) => one?.decorated === true),
      (plain) => ({
        token,
        apiBaseUrl: this.apiBaseUrl,
        timeoutMs: this.timeoutMs,
        method: 'sendMediaGroup',
        multipart: mediaGroupUploadBody({ chatId: message.chatId, items: items(plain) }),
      }),
    );
    return this.classify(outcome).sent;
  }

  /**
   * A caption rendered from its template in the key's own format — and, for a PLAIN_TEXT key
   * whose value carries a provider's formatting (`CustomerCaption.markup`), that formatting
   * placed as entities and bounded with the text (`placeCaptionEntities`).
   */
  private async renderCaption(
    scope: TenantContext,
    caption: CustomerCaption,
    botInstanceId: BotInstanceId,
  ): Promise<RenderedCaption> {
    // Track 3 §2: rendered already, by the one renderer of its key; sent exactly as given.
    if (caption.rendered !== undefined) {
      const wire = { caption: caption.rendered.text, entities: caption.rendered.entities };
      return { ...wire, html: false, decorated: false, fallback: wire };
    }
    // A caption cannot carry a rich table: a hand-written one reads as plain lines here too.
    const text = plainTableText(await this.messageText(scope, caption.templateKey, caption.values));
    // UX Batch 01 item 4: a template whose every line was dropped renders nothing, and a
    // bare file is told apart from another service's by its fallback.
    if (text.trim() === '' && caption.fallback !== undefined) {
      return this.renderCaption(scope, caption.fallback, botInstanceId);
    }
    const format = templateDefinition(caption.templateKey).format;
    const html = format === 'TELEGRAM_HTML';
    /*
     * Premium UI: the markers are decorated FIRST, on the rendered text, and the provider's
     * entities are placed on the result — a marker is shorter than its emoji only in one
     * direction, and placing before decorating would move every provider offset after it.
     * The custom entities are then bounded with the caption: one that no longer lies whole
     * inside it is dropped, never clipped.
     */
    const decoration = await this.decorationFor(scope, botInstanceId);
    const decorated = decorateAppearance(text, format, decoration);
    const plain = decorateAppearance(text, format, NO_DECORATION);
    const provider =
      html || caption.markup === undefined
        ? undefined
        : { value: caption.values[caption.markup.token], entities: caption.markup.entities };
    const place = (body: string, custom: readonly CustomEmojiEntity[]) => {
      if (html) return { caption: body, entities: [] as readonly TelegramMessageEntity[] };
      /*
       * Without provider markup the caption is NOT bounded here: `sendFile` still has to see
       * a caption over the bound to refuse a `captionWhole` one, and the body builders cut a
       * plain caption (`boundCaption`) and drop the entities past the cut themselves.
       */
      const placed =
        provider === undefined || typeof provider.value !== 'string'
          ? { caption: body, entities: [] as readonly TelegramMessageEntity[] }
          : placeCaptionEntities(body, provider.value, provider.entities);
      const entities: TelegramMessageEntity[] = [
        ...placed.entities,
        ...entitiesWithin(custom, 0, placed.caption.length),
      ].sort((a, b) => a.offset - b.offset || b.length - a.length);
      return { caption: placed.caption, entities };
    };
    return {
      ...place(decorated.text, decorated.entities),
      html,
      decorated: decorated.decorated > 0,
      fallback: place(plain.text, []),
    };
  }

  /**
   * R2: a FILE message's caption, edited in place — a reviewer's receipt turned into the
   * decision taken on it. R3's `edit` rules: the tenant's template in the key's own format,
   * the keyboard always sent (an empty one removes the buttons), "not modified" is
   * DELIVERED, and every definite refusal is REFUSED `NOT_EDITABLE`. An HTML caption over
   * the bound is refused without a request; a plain one is cut, as `sendFile` cuts it.
   */
  async editCaption(
    scope: TenantContext,
    message: CustomerEditMessage,
  ): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    // A caption cannot carry a rich table: a hand-written one reads as plain lines here too.
    const rendered = plainTableText(
      await this.messageText(scope, message.templateKey, message.values),
    );
    const format = templateDefinition(message.templateKey).format;
    const html = format === 'TELEGRAM_HTML';
    // Premium UI: the same decoration a fresh send of this key would get, by the same path.
    const decoration = await this.decorationFor(scope, message.botInstanceId);
    const decorated = decorateAppearance(rendered, format, decoration);
    const caption = decorated.text;
    // Round N (F1): a caption that must arrive whole is refused, not cut, over the bound.
    if (message.whole === true && caption.length > TELEGRAM_CAPTION_MAX) {
      return { outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' };
    }
    if (caption.length === 0 || (html && caption.length > TELEGRAM_CAPTION_MAX)) {
      return { outcome: 'REFUSED', reason: 'NOT_EDITABLE' };
    }
    const buttons = await this.labelButtons(
      scope,
      message.botInstanceId,
      message.buttons,
      decoration,
    );
    const iconed = this.keyboardIconSource(buttons);
    const plainCaption = html ? undoHtmlDecoration(caption) : caption;
    const { raw: outcome } = await this.deliverDecorated(
      scope,
      message,
      decorated.decorated > 0,
      (plain) => ({
        token,
        apiBaseUrl: this.apiBaseUrl,
        timeoutMs: this.timeoutMs,
        method: 'editMessageCaption',
        body: editCaptionBody({
          chatId: message.chatId,
          messageId: message.messageId,
          caption: plain ? plainCaption : caption,
          html,
          buttons: plain ? withoutButtonIcons(buttons) : buttons,
          captionEntities: plain ? [] : decorated.entities,
        }),
      }),
      iconed,
    );
    return this.classifyEdit(outcome);
  }

  async editMedia(
    scope: TenantContext,
    message: CustomerMediaEditMessage,
  ): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    const rendered = await this.renderCaption(
      scope,
      { templateKey: message.templateKey, values: message.values },
      message.botInstanceId,
    );
    if (rendered.caption.length > TELEGRAM_CAPTION_MAX) {
      return { outcome: 'REFUSED', reason: 'CAPTION_OVER_BOUND' };
    }
    const buttons = await this.labelButtons(
      scope,
      message.botInstanceId,
      message.buttons,
      await this.decorationFor(scope, message.botInstanceId),
    );
    const iconed = this.keyboardIconSource(buttons);
    const { raw: outcome } = await this.deliverDecorated(
      scope,
      message,
      rendered.decorated,
      (plain) => {
        const wire = plain ? rendered.fallback : rendered;
        return {
          token,
          apiBaseUrl: this.apiBaseUrl,
          timeoutMs: this.timeoutMs,
          method: 'editMessageMedia',
          ...editMediaBody({
            chatId: message.chatId,
            messageId: message.messageId,
            kind: message.kind,
            source:
              message.source.kind === 'FILE_ID'
                ? { fileId: message.source.fileId }
                : {
                    bytes: message.source.bytes,
                    fileName: message.source.fileName,
                    mimeType: message.source.mimeType,
                  },
            caption: wire.caption,
            html: rendered.html,
            captionEntities: wire.entities,
            buttons: plain ? withoutButtonIcons(buttons) : buttons,
          }),
        };
      },
      iconed,
    );
    const sent = this.classifyEdit(outcome);
    return outcome.outcome === 'SUCCEEDED' && outcome.file !== undefined
      ? { ...sent, file: outcome.file }
      : sent;
  }

  /** R2: every button off a message this bot sent; its text stays. */
  async clearButtons(
    scope: TenantContext,
    message: CustomerMessageRef,
  ): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    const outcome = await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      method: 'editMessageReplyMarkup',
      body: clearKeyboardBody(message),
    });
    if (isMessageNotModified(outcome)) return { outcome: 'DELIVERED' };
    return this.classify(outcome).sent;
  }

  /** R2: deletes a message in a private chat. Best effort; the outcome is returned. */
  async remove(scope: TenantContext, message: CustomerMessageRef): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    const outcome = await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      method: 'deleteMessage',
      body: deleteMessageBody(message),
    });
    return this.classify(outcome).sent;
  }

  /**
   * Codex review of PR #238 (P1): BEST EFFORT. The send's outcome is already decided by
   * Telegram's answer; a condition write that throws used to replace an UNKNOWN with an
   * exception, and a caller that had stamped `markSendStarted` would then reclaim and resend
   * a message that may have been delivered. The outcome always reaches the caller.
   */
  private async recordFailure(
    scope: TenantContext,
    message: CustomerMessage,
    reason: SendFailureReason,
    errorCode: string | null,
    transportObservation?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.bestEffort(
      'record the send-failure condition',
      undefined,
      () =>
        this.opsLog.record(scope, {
          code: CUSTOMER_SEND_FAILED_CODE,
          severity: 'ERROR',
          message: MESSAGE_FOR[reason],
          // B1: the token condition is its own row, so each row's sentence stays true.
          dedupeKey:
            reason === 'TOKEN_REJECTED'
              ? customerTokenConditionKey(message.botInstanceId)
              : customerSendConditionKey(message.botInstanceId),
          context: {
            botInstanceId: message.botInstanceId,
            templateKey: message.templateKey,
            // Round 5A item 1: WHAT could not be sent — the closed kind, never the text — so the
            // group names it in Persian. Absent for a reply that is not a lane notification.
            ...(notificationKindOf(message.templateKey) === null
              ? {}
              : { notificationKind: notificationKindOf(message.templateKey) }),
            reason,
            ...(transportObservation === undefined ? {} : { transportObservation }),
            ...(errorCode === null ? {} : { errorCode }),
          },
        }),
      { botInstanceId: message.botInstanceId },
    );
  }

  /**
   * Stops the spinner on a tapped button, and reports nothing.
   *
   * Deliberately silent on failure, including a missing token. The durable work is
   * already committed and the customer's real answer is a separate message with its own
   * recorded outcome; a failed cosmetic call that opened the send-failure condition
   * would make an operator's "this bot is not replying" alarm fire for a bot that is
   * replying. Telegram also expires a callback query after about a minute, so a
   * redelivered update legitimately fails here and must not be news.
   */
  async acknowledge(
    scope: TenantContext,
    input: {
      readonly callbackQueryId: string;
      readonly botInstanceId: BotInstanceId;
      readonly toast?: {
        readonly templateKey: TemplateKey;
        readonly values: TemplateValues;
        readonly showAlert?: true;
      };
    },
  ): Promise<void> {
    const token = await this.bots.tokenForBotInstance(scope, input.botInstanceId);
    if (token === null) return;
    // R3: the notice is a rendered template like every other customer string.
    const text =
      input.toast === undefined
        ? undefined
        : // A toast carries no entities either: the fallback emoji, like a button label.
          appearanceFallbackText(
            await this.templates.render(scope, input.toast.templateKey, input.toast.values),
          );
    await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      method: 'answerCallbackQuery',
      body: callbackAnswerBody({
        callbackQueryId: input.callbackQueryId,
        ...(text === undefined ? {} : { text }),
        ...(input.toast?.showAlert === true ? { showAlert: true } : {}),
      }),
    });
  }

  /**
   * R3: rewrites the customer's own message in place — the service card.
   *
   * One request, never split: a card that no longer fits one message cannot be edited
   * into place, and is refused `NOT_EDITABLE` without a request so the caller sends it
   * (which `send` splits). "Message is not modified" is success — the message already
   * says this. Every other definite refusal — the message was deleted, is too old, or is
   * a photo with no text to edit — is `NOT_EDITABLE`, the caller's cue for its one
   * fallback. Like `sendFile`, nothing here opens the send-failure condition: an edit
   * that could not land is followed by a send that records its own outcome.
   */
  async edit(scope: TenantContext, message: CustomerEditMessage): Promise<CustomerSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return { outcome: 'REFUSED' };
    const rendered = plainTableText(
      await this.messageText(scope, message.templateKey, message.values),
    );
    const format = templateDefinition(message.templateKey).format;
    const html = format === 'TELEGRAM_HTML';
    /*
     * Premium UI: the SAME renderer and the same decoration `send` uses, so a card edited
     * in place and the same card sent fresh carry the same text and the same entities
     * (`telegram-messenger-appearance.test.ts` asserts the parity).
     */
    const decoration = await this.decorationFor(scope, message.botInstanceId);
    const decorated = decorateAppearance(rendered, format, decoration);
    const text = decorated.text;
    // Round N (F1): a body that must arrive whole says WHY it was refused.
    if (message.whole === true && text.length > TELEGRAM_MESSAGE_MAX) {
      return { outcome: 'REFUSED', reason: 'TEXT_OVER_BOUND' };
    }
    if (text.length === 0 || text.length > TELEGRAM_MESSAGE_MAX) {
      return { outcome: 'REFUSED', reason: 'NOT_EDITABLE' };
    }
    const buttons = await this.labelButtons(
      scope,
      message.botInstanceId,
      message.buttons,
      decoration,
    );
    /*
     * R4 PR-F (F1): with «دکمه‌های داخل پیام» on, the screen is edited into a rich message —
     * `editMessageText` with `rich_message`. A definite refusal (other than "not modified")
     * falls back to the ordinary edit below, once; with the switch off nothing is sent here.
     */
    // An edit with no buttons is not an inline-button screen: the ordinary edit, as `send`.
    const richOutcome =
      buttons.length > 0 ? await this.richEdit(scope, message, token, buttons, decoration) : null;
    if (richOutcome !== null) return this.classifyEdit(richOutcome);
    const iconed = this.keyboardIconSource(buttons);
    const plainText = html ? undoHtmlDecoration(text) : text;
    const { raw: outcome } = await this.deliverDecorated(
      scope,
      message,
      decorated.decorated > 0,
      (plain) => ({
        token,
        apiBaseUrl: this.apiBaseUrl,
        timeoutMs: this.timeoutMs,
        method: 'editMessageText',
        body: editMessageBody({
          chatId: message.chatId,
          messageId: message.messageId,
          text: plain ? plainText : text,
          html,
          buttons: plain ? withoutButtonIcons(buttons) : buttons,
          entities: plain ? [] : decorated.entities,
        }),
      }),
      iconed,
    );
    return this.classifyEdit(outcome);
  }

  /**
   * One button's text. The ONE place money on a button is formatted.
   *
   * `formatMoney` is the same function the message body uses, so an amount on a button
   * and the same amount in the text it sits under cannot be written two different ways.
   *
   * R11 hotfix: `isolateMoney` (a personally discounted line) writes each amount with
   * `formatMoneyIsolated` instead — the same figure and unit, the figure in a left-to-right
   * isolate — so the price stays one run in logical order inside the right-to-left label
   * the suffix follows. Without it the label is exactly what it always was.
   */
  private async labelText(
    scope: ScopeContext,
    label: CustomerButtonLabel,
    isolateMoney = false,
  ): Promise<string> {
    const money = isolateMoney ? formatMoneyIsolated : formatMoney;
    if (label.kind === 'TEMPLATE') {
      // A button carries no entities, so a marker on a label is always its fallback emoji.
      const values = label.values ?? {};
      const text = appearanceFallbackText(await this.templates.render(scope, label.key, values));
      return isolateMoney ? isolateRenderedMoney(text, values) : text;
    }
    if (label.kind === 'AMOUNT') return money(label.amount);
    return label.amount === undefined ? label.text : `${label.text} — ${money(label.amount)}`;
  }

  /**
   * R11 hotfix: what follows a personally discounted BUTTON's label (the discounted price,
   * the one the quote charges): «(20٪ تخفیف)», `bot.pricing.personal_discount_button_suffix`.
   * Never the price it replaces: a button is plain text (no `parse_mode`, no entities), and
   * the U+0336 strike A9 drew there split the figure into reversed bidi runs inside the
   * right-to-left label. The struck price stays where real formatting exists — the rich plan
   * table below, the invoice text, the mini app.
   */
  private async personalDiscountButtonSuffix(
    scope: ScopeContext,
    percent: number,
  ): Promise<string> {
    return appearanceFallbackText(
      await this.templates.render(scope, 'bot.pricing.personal_discount_button_suffix', {
        percent,
      }),
    );
  }

  /** R11 A9: `bot.pricing.personal_discount_tag`, as plain text (the rich plan table's cell). */
  private async personalDiscountTag(scope: ScopeContext, percent: number): Promise<string> {
    return appearanceFallbackText(
      await this.templates.render(scope, 'bot.pricing.personal_discount_tag', { percent }),
    );
  }

  /**
   * A label is either a catalogue key or tenant data. One place that knows which.
   *
   * Phase 2 Item 3: a registry button also takes its optional premium ICON here
   * (`bot.inline_button_icons`) — only when `decoration` is the SENDING bot's and that bot may
   * carry custom emoji (`mayCarryCustomEmoji`, a recorded `SENT`). The text and the route are
   * never touched by it; a caller that sends an iconed keyboard owns the one icon-less retry.
   */
  private async labelButtons(
    scope: TenantContext,
    botInstanceId: string,
    supplied: readonly CustomerButton[],
    decoration: AppearanceDecoration,
  ): Promise<TelegramButton[]> {
    const readLayout = this.inlineStyles?.paymentLayoutFor;
    const layout =
      readLayout !== undefined &&
      supplied.some(({ inline }) => inline !== undefined && isPaymentLayoutButton(inline))
        ? await this.bestEffort('read payment button layout', null, () =>
            readLayout(scope, botInstanceId),
          )
        : null;
    const buttons =
      layout === null || layout.rows.length === 0
        ? supplied
        : arrangePaymentButtons(supplied, layout.rows);
    const labelled: TelegramButton[] = [];
    const buttonDecoration = keyboardAppearance(decoration);
    const namesRegistryButton = buttons.some((button) => button.inline !== undefined);
    // Read once per keyboard, and only for a keyboard that names a registry button.
    const styles: InlineButtonStyles =
      this.inlineStyles !== undefined && namesRegistryButton
        ? await this.bestEffort('read the inline button styles', {}, () =>
            // Codex P2: a style read that fails draws the client default; never fails a keyboard.
            (this.inlineStyles as InlineButtonStyleReader).stylesFor(scope),
          )
        : {};
    // Item 3: read once, and only when a registry button could carry an icon from THIS bot.
    const icons: InlineButtonIcons =
      this.inlineStyles?.iconsFor !== undefined &&
      namesRegistryButton &&
      mayCarryCustomEmoji(buttonDecoration)
        ? await this.bestEffort('read the inline button icons', {}, () =>
            // D4: an icon read that fails draws the labels alone; it never fails the keyboard.
            (this.inlineStyles as Required<InlineButtonStyleReader>).iconsFor(scope),
          )
        : {};
    // UX Batch 01, item 2: read once, and only for a keyboard that lists categories.
    const categoryOf = (button: CustomerButton): string | undefined =>
      'data' in button && button.inline === 'catalog.category' ? button.category : undefined;
    const colors: CategoryColors =
      this.inlineStyles?.categoryColorsFor !== undefined &&
      buttons.some((button) => categoryOf(button) !== undefined)
        ? await this.bestEffort('read the category colours', {}, () =>
            (this.inlineStyles as Required<InlineButtonStyleReader>).categoryColorsFor(scope),
          )
        : {};
    /*
     * Phase 2 Item 2: read once, and only for a keyboard that lists categories. The `after`
     * emoji is ordinary text and is drawn by every bot; the `before` icon only by one that may
     * carry custom emoji, exactly as Item 3's icons.
     */
    const categoryIcons: CategoryIcons =
      this.inlineStyles?.categoryIconsFor !== undefined &&
      buttons.some((button) => categoryOf(button) !== undefined)
        ? await this.bestEffort('read the category icons', {}, () =>
            (this.inlineStyles as Required<InlineButtonStyleReader>).categoryIconsFor(scope),
          )
        : {};
    const paymentMethods: PaymentMethodAppearances =
      this.inlineStyles?.paymentMethodAppearancesFor !== undefined &&
      buttons.some((button) => 'paymentMethod' in button && button.paymentMethod !== undefined)
        ? await this.bestEffort('read payment button appearance', {}, () =>
            (this.inlineStyles as Required<InlineButtonStyleReader>).paymentMethodAppearancesFor(
              scope,
            ),
          )
        : {};
    const iconsAllowed = mayCarryCustomEmoji(buttonDecoration);
    const ownIconCategories: string[] = [];
    for (const button of buttons) {
      const category = categoryOf(button);
      const look = button.inline === undefined ? undefined : layout?.appearances[button.inline];
      const captchaAnswer = isCaptchaAnswerButton(button.inline);
      const registered =
        button.inline === undefined || captchaAnswer
          ? undefined
          : decoration.buttonEmoji?.inline[button.inline];
      const override =
        category === undefined
          ? registered
          : (decoration.buttonEmoji?.categories[category] ??
            (categoryIconOf(category, categoryIcons).before === null ? registered : undefined));
      const method =
        'paymentMethod' in button && button.paymentMethod !== undefined
          ? paymentMethods[button.paymentMethod]
          : undefined;
      // R11 A9 + hotfix: a personally discounted line shows ONE price, isolated, and the percent.
      const discount = 'data' in button ? button.personalDiscount : undefined;
      const answer =
        captchaAnswer && button.label.kind === 'TEMPLATE'
          ? (button.label.values?.answer ?? button.label.values?.emoji)
          : undefined;
      const baseLabel =
        typeof answer === 'number' || typeof answer === 'string'
          ? String(answer)
          : discount === undefined
            ? await this.labelText(scope, button.label)
            : `${await this.labelText(scope, button.label, true)} ${await this.personalDiscountButtonSuffix(
                scope,
                discount.percent,
              )}`;
      const rendered =
        'data' in button && button.resellerPercent !== undefined && discount === undefined
          ? baseLabel +
            ' | ' +
            appearanceFallbackText(
              await this.templates.render(scope, 'bot.reseller.savings_short', {
                percent: button.resellerPercent,
              }),
            )
          : baseLabel;
      const label =
        'data' in button && button.serviceNote !== undefined
          ? `${rendered} | \u2068${button.serviceNote}\u2069`
          : look === undefined || button.inline === undefined
            ? rendered
            : paymentButtonText(button.inline, rendered, look);
      // Item 2: a category's `after` emoji follows its label; with none the label is unchanged.
      const ordinaryText =
        category === undefined
          ? label
          : categoryButtonText(label, categoryIconOf(category, categoryIcons).after);
      /*
       * Owner spec §6: the registry button's style, `default` omitted. The route below is
       * the caller's and the style never touches it. A category button takes its own
       * category's colour first (item 2), through the one fallback rule.
       */
      const inheritedStyle =
        button.inline === undefined
          ? 'default'
          : (('derivedStyle' in button ? button.derivedStyle : undefined) ??
            (category !== undefined
              ? categoryButtonStyleOf(category, colors, styles)
              : inlineButtonStyleOf(button.inline, styles)));
      const style = captchaAnswer
        ? 'default'
        : (look?.style ?? method?.buttonStyle ?? inheritedStyle);
      /*
       * Item 2: a category button's icon is its own `before` first, then the generic category
       * button's (Item 3) — and, like every icon, only from a bot that may carry custom emoji.
       */
      const inheritedIcon =
        !iconsAllowed || button.inline === undefined || captchaAnswer
          ? null
          : method?.customEmojiId !== undefined
            ? method.customEmojiId
            : category !== undefined
              ? categoryButtonIconOf(category, categoryIcons, icons)
              : inlineButtonIconOf(button.inline, icons);
      const explicitMethod = method?.customEmojiId !== undefined;
      const paymentFallback =
        'paymentMethod' in button && button.paymentMethod !== undefined
          ? decoration.buttonEmoji?.paymentFallbacks?.[button.paymentMethod]
          : undefined;
      const customIcon =
        look?.emoji !== undefined
          ? undefined
          : paymentFallback !== undefined && paymentFallback.id === method?.customEmojiId
            ? paymentFallback
            : !explicitMethod && override?.mode === 'CUSTOM'
              ? override.icon
              : undefined;
      const icon =
        look?.emoji !== undefined
          ? null
          : explicitMethod || override === undefined
            ? inheritedIcon
            : iconsAllowed
              ? (customIcon?.id ?? null)
              : null;
      if (
        icon !== null &&
        category !== undefined &&
        (customIcon !== undefined || categoryIconOf(category, categoryIcons).before !== null)
      ) {
        ownIconCategories.push(category);
      }
      // Registered buttons use their own icon settings, including the plain default.
      // A template button outside the registry may use a slot for its Unicode prefix.
      const semantic =
        button.inline === undefined && button.label.kind === 'TEMPLATE'
          ? leadingAppearance(ordinaryText, buttonDecoration)
          : null;
      const cleanupAllowed =
        category !== undefined || inlineButtonAllowsEmojiCleanup(button.inline);
      const ending = category === undefined ? null : categoryIconOf(category, categoryIcons).after;
      const fallbackText =
        customIcon === undefined
          ? ordinaryText
          : categoryButtonText(buttonEmojiLabel(label, customIcon, false), ending);
      const text =
        semantic?.remaining ??
        (customIcon === undefined
          ? ordinaryText
          : icon === null
            ? fallbackText
            : categoryButtonText(
                buttonEmojiLabel(
                  label,
                  cleanupAllowed ? customIcon : { fallback: customIcon.fallback },
                  true,
                ),
                ending,
              ));
      const styled = {
        ...(style === 'default' ? {} : { style }),
        ...(icon === null ? {} : { iconCustomEmojiId: icon }),
        ...(icon !== null && (customIcon !== undefined || typeof method?.customEmojiId === 'string')
          ? { keepIconInRichMessage: true as const }
          : {}),
        ...(icon !== null && customIcon !== undefined ? { fallbackText } : {}),
        ...(semantic === null
          ? {}
          : {
              iconCustomEmojiId: semantic.id,
              fallbackText: ordinaryText,
            }),
      };
      /*
       * The union is discriminated by the field that IS the difference, not by a `kind`
       * tag beside it. A URL button carries a link the client opens; a copy button
       * carries a string for the clipboard; a callback button carries a route. Each has
       * exactly one of the three, and a tag would be a fourth thing to keep in step
       * with the three that decide it.
       */
      if ('webAppUrl' in button) {
        const url = new URL(validatedButtonUrl(button.webAppUrl));
        if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
          throw new Error('A Telegram Mini App button requires a public HTTPS URL.');
        }
        labelled.push({ text, webAppUrl: url.href, ...rowOf(button), ...styled });
      } else if ('url' in button) {
        labelled.push({ text, url: validatedButtonUrl(button.url), ...rowOf(button), ...styled });
      } else if ('copyText' in button) {
        labelled.push({ text, copyText: button.copyText, ...rowOf(button), ...styled });
      } else {
        labelled.push({ text, data: button.data, ...rowOf(button), ...styled });
      }
    }
    this.keyboardSources.set(labelled, { buttons, categories: ownIconCategories });
    return labelled;
  }

  /**
   * Closes it, and only when there is something to close.
   *
   * The open set is read from the rows rather than from this process, so whichever
   * replica sees a send succeed resolves the condition — including one that started
   * after the failure was recorded. A write on every success instead of a read would
   * either append a row per message or, deduplicated, funnel every reply for a bot
   * through one `FOR UPDATE`-locked row.
   *
   * Two concurrent successes can both read "open" and both record a recovery. That is
   * two one-shot INFO rows where one would do, the second resolving nothing; it is
   * bounded by the number of failure-to-recovery transitions and visible in the log,
   * and the alternative — taking a transaction around a send — is the rule in
   * `docs/conventions.md` that forbids network calls inside one.
   */
  /**
   * Premium UI: «ارسال پیام آزمایشی» — the test message, with EVERY configured slot decorated
   * whatever this bot's earlier test said, because the test is how that answer is found.
   * One request, never split, never retried plain: the point is Telegram's verdict on the
   * decoration, read into the closed vocabulary the bot row stores. A `SENT` closes the
   * bot's open decoration-failure condition, if any — the one place it can honestly end.
   */
  async sendAppearanceProbe(
    scope: TenantContext,
    message: AppearanceProbeMessage,
  ): Promise<AppearanceProbeResult> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) {
      return { outcome: 'REJECTED', errorCode: 'appearance.telegram_rejected', decoratedSlots: 0 };
    }
    /*
     * The human-readable part is the tenant's editable template, rendered with its markers
     * as FALLBACK only; the decoration goes on a fixed block naming EVERY slot, appended
     * here, so an override that omits a marker cannot make a `SENT` vouch for a slot the
     * message never carried (Codex, PR #121, finding 6). `decoratedSlots` is therefore
     * exactly the number of configured, switched-on slots.
     */
    const rendered = appearanceFallbackText(
      await this.templates.render(scope, message.templateKey, {}),
    );
    const format = templateDefinition(message.templateKey).format;
    const decoration =
      this.appearance === undefined
        ? NO_DECORATION
        : await this.appearance.configuredDecoration(scope);
    let emojiIdCheck: AppearanceProbeResult['emojiIdCheck'];
    if (message.verifyEmojiIds) {
      emojiIdCheck = await this.checkEmojiIds(token, decoration, message.buttonEmojiIds ?? []);
      if (emojiIdCheck.missingSlots.length > 0) {
        return {
          outcome: 'REJECTED',
          errorCode: 'appearance.custom_emoji_refused',
          decoratedSlots: 0,
          emojiIdCheck,
        };
      }
    }
    const diagnostics = emojiIdCheck === undefined ? {} : { emojiIdCheck };
    const testEmoji = message.testEmoji;
    const block =
      testEmoji === undefined
        ? APPEARANCE_PROBE_BLOCK
        : customEmojiMarker(testEmoji.id, testEmoji.fallback);
    const decorated = decorateAppearance(
      `${rendered}\n\n${block}`,
      format,
      testEmoji === undefined ? decoration : { ...decoration, eligible: true },
    );
    if (decorated.text.length === 0 || decorated.text.length > TELEGRAM_MESSAGE_MAX) {
      return {
        outcome: 'REJECTED',
        errorCode: 'appearance.telegram_rejected',
        decoratedSlots: decorated.decorated,
        ...diagnostics,
      };
    }
    const raw = await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      body: textMessageBody({
        chatId: message.chatId,
        text: decorated.text,
        html: format === 'TELEGRAM_HTML',
        entities: decorated.entities,
      }),
    });
    const decoratedSlots = decorated.decorated;
    if (raw.outcome === 'SUCCEEDED') {
      await this.recordDecorationRecovery(scope, message.botInstanceId);
      return { outcome: 'SENT', errorCode: null, decoratedSlots, ...diagnostics };
    }
    if (raw.outcome === 'FAILED_RETRYABLE') {
      return raw.errorCode === 'telegram.rate_limited'
        ? {
            outcome: 'RATE_LIMITED',
            errorCode: 'appearance.rate_limited',
            decoratedSlots,
            ...diagnostics,
          }
        : {
            outcome: 'UNREACHABLE',
            errorCode: 'appearance.telegram_unreachable',
            decoratedSlots,
            ...diagnostics,
          };
    }
    return {
      outcome: 'REJECTED',
      errorCode: classifyProbeRefusal(raw.errorMessage),
      decoratedSlots,
      ...diagnostics,
    };
  }

  async checkButtonEmojiIds(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
    buttonEmojiIds: readonly string[],
  ): Promise<NonNullable<AppearanceProbeResult['emojiIdCheck']>> {
    const token = await this.bots.tokenForBotInstance(scope, botInstanceId);
    if (token === null) return { status: 'UNAVAILABLE', missingSlots: [] };
    return this.checkEmojiIds(token, NO_DECORATION, buttonEmojiIds);
  }

  async loadEmojiPreviews(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
    ids: readonly string[],
  ) {
    const token = await this.bots.tokenForBotInstance(scope, botInstanceId);
    if (token === null) return [];
    const config = {
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: Math.min(this.timeoutMs, 2_500),
    };
    const stickers = await telegramCustomEmojiStickerFiles(config, ids);
    if (stickers === null) return [];
    const entries = await Promise.all(
      [...stickers].map(async ([id, fileId]): Promise<AppearanceEmojiPreview | null> => {
        if (fileId === null) return null;
        const fetched = await telegramFetchFile({
          ...config,
          fileBaseUrl: this.apiBaseUrl,
          fileId,
          maxBytes: APPEARANCE_PREVIEW_MAX_BYTES,
        });
        if (fetched.outcome !== 'SUCCEEDED') return null;
        const bytes = Buffer.from(fetched.bytes);
        const mimeType =
          bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
            ? 'image/png'
            : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
              ? 'image/webp'
              : null;
        return mimeType === null ? null : { id, mimeType, contentBase64: bytes.toString('base64') };
      }),
    );
    return entries.filter((entry) => entry !== null);
  }

  async sendPreview(
    scope: TenantContext,
    input: Pick<AppearanceProbeMessage, 'botInstanceId' | 'chatId'> & {
      readonly preview: AppearanceDeliveryPreview;
      readonly ordinary: boolean;
    },
  ): Promise<AppearanceDeliveryResponse> {
    const { botInstanceId, chatId, preview } = input;
    const token = await this.bots.tokenForBotInstance(scope, botInstanceId);
    if (token === null) return { outcome: 'REJECTED', ordinary: true };
    const decoration = input.ordinary
      ? NO_DECORATION
      : await this.decorationFor(scope, botInstanceId);
    const keyboardEligible = mayCarryCustomEmoji(keyboardAppearance(decoration));
    const keyboard = preview.kind === 'template' ? [] : preview.rows;
    const notice = '🧪 پیش‌نمایش ظاهر ربات';
    const definition =
      preview.kind === 'template' && isTemplateKey(preview.key)
        ? templateDefinition(preview.key)
        : undefined;
    const format = definition?.format ?? 'PLAIN_TEXT';
    const caption = preview.kind === 'template' && preview.caption === true;
    const html = format === 'TELEGRAM_HTML';
    const rendered =
      preview.kind === 'template' && definition !== undefined
        ? renderAppearancePreview(definition, overrideBodyForFormat(definition, preview.body))
        : '';
    const body = caption
      ? rendered
      : rendered === ''
        ? notice
        : `${notice}

${rendered}`;
    const plain = decorateAppearance(body, format, NO_DECORATION);
    const premium = decorateAppearance(body, format, decoration);
    const limit = caption ? TELEGRAM_CAPTION_MAX : TELEGRAM_MESSAGE_MAX;
    // HTML has a bounded input, and Telegram applies its limit after parsing tags
    // and entities. Checking raw HTML length would drop valid custom emoji.
    const ordinaryKeyboard =
      !keyboardEligible ||
      !keyboard.some((row) => row.some((button) => button.customEmojiId !== undefined));
    let ordinary = premium.decorated === 0 && ordinaryKeyboard;
    if (plain.text.trim() === '' || (!html && plain.text.length > limit))
      return { outcome: 'REJECTED', ordinary: true };

    const request = (fallback: boolean): TelegramRequest => {
      const content = fallback ? plain : premium;
      const base = { token, apiBaseUrl: this.apiBaseUrl, timeoutMs: this.timeoutMs };
      if (caption) {
        return {
          ...base,
          method: 'sendDocument',
          multipart: fileUploadBody({
            chatId,
            kind: 'DOCUMENT',
            bytes: new TextEncoder().encode(notice),
            fileName: 'appearance-preview.txt',
            mimeType: 'text/plain',
            caption: content.text,
            html,
            captionEntities: content.entities,
          }),
        };
      }
      const rows = keyboard.map((row) =>
        row.map((button) => {
          const id = !fallback && keyboardEligible ? button.customEmojiId : undefined;
          return {
            text: id === undefined ? button.ordinary : button.premium,
            ...(button.buttonStyle === undefined || button.buttonStyle === 'default'
              ? {}
              : { style: button.buttonStyle }),
            ...(id === undefined ? {} : { iconCustomEmojiId: id }),
          };
        }),
      );
      return {
        ...base,
        method: 'sendMessage',
        body: textMessageBody({
          chatId,
          text: content.text,
          html,
          entities: content.entities,
          ...(preview.kind === 'reply'
            ? {
                keyboard: rows.map((row) =>
                  row.map((button) => ({
                    ...button,
                    text: `${APPEARANCE_TEST_REPLY_PREFIX}${button.text}`,
                  })),
                ),
                persistentKeyboard: false,
              }
            : preview.kind === 'inline'
              ? {
                  buttons: rows.flatMap((row, index) =>
                    row.map((button) => ({
                      ...button,
                      row: index,
                      copyText: notice,
                    })),
                  ),
                }
              : {}),
        }),
      };
    };
    let result = await telegramSend(request(ordinary));
    if (
      !ordinary &&
      result.outcome === 'FAILED_PERMANENT' &&
      result.errorCode === 'telegram.rejected.400' &&
      (isCustomEmojiDenial(result.errorMessage) ||
        /BUTTON_TYPE_INVALID|entit(?:y|ies)/iu.test(result.errorMessage))
    ) {
      ordinary = true;
      result = await telegramSend(request(true));
    }
    const { sent } = this.classify(result);
    return {
      ordinary,
      outcome:
        sent.outcome === 'DELIVERED'
          ? 'SENT'
          : sent.outcome === 'RATE_LIMITED'
            ? 'RATE_LIMITED'
            : sent.outcome === 'UNKNOWN'
              ? 'UNREACHABLE'
              : 'REJECTED',
    };
  }

  async sendKeyboardProbe(
    scope: TenantContext,
    message: Pick<AppearanceProbeMessage, 'botInstanceId' | 'chatId'>,
    emojiId: string,
  ): ReturnType<typeof telegramVerifyInlineKeyboardEmoji> {
    const token = await this.bots.tokenForBotInstance(scope, message.botInstanceId);
    if (token === null) return 'UNAVAILABLE';
    const text = 'آزمون ایموجی دکمهٔ ربات';
    return telegramVerifyInlineKeyboardEmoji(
      {
        token,
        apiBaseUrl: this.apiBaseUrl,
        timeoutMs: this.timeoutMs,
        body: textMessageBody({
          chatId: message.chatId,
          text,
          html: false,
          buttons: [{ text, copyText: text, iconCustomEmojiId: emojiId }],
        }),
      },
      emojiId,
    );
  }

  private async checkEmojiIds(
    token: string,
    decoration: AppearanceDecoration,
    buttonEmojiIds: readonly string[],
  ): Promise<NonNullable<AppearanceProbeResult['emojiIdCheck']>> {
    const buttonIds = [...new Set(buttonEmojiIds)];
    const found = await telegramExistingCustomEmoji(
      { token, apiBaseUrl: this.apiBaseUrl, timeoutMs: this.timeoutMs },
      [...decoration.customEmoji.values(), ...buttonIds],
    );
    if (found === null) return { status: 'UNAVAILABLE', missingSlots: [] };
    const missingSlots = [...decoration.customEmoji]
      .filter(([, id]) => !found.has(id))
      .map(([slot]) => slot);
    const missingButtonIds = buttonIds.filter((id) => !found.has(id));
    return {
      status: 'CHECKED',
      missingSlots,
      ...(missingButtonIds.length === 0 ? {} : { missingButtonIds }),
    };
  }

  /** R5C-2 B3: whether inline buttons sit inside the bubble for this tenant. */
  async buttonsInBubble(scope: TenantContext): Promise<boolean> {
    return (await this.richModeFor(scope)).enabled;
  }

  /** R4 PR-F: the tenant's rich-message switches; unreadable is off, today's behaviour. */
  private async richModeFor(scope: TenantContext): Promise<RichMessageMode> {
    const rich = this.rich;
    if (rich === undefined) return RICH_MESSAGES_OFF;
    return this.bestEffort('read the rich-message switches', RICH_MESSAGES_OFF, () =>
      rich.modeFor(scope),
    );
  }

  /**
   * R4 PR-F: one screen as rich blocks — its text, the plan table when its buttons carry plan
   * figures (F2), and its buttons — or null when the switch is off or the text cannot be
   * converted exactly (`richBlocksFromText`), in which case the ordinary path sends it.
   *
   * The text is rendered with its date values marked (F6) and decorated with the SENDING
   * bot's custom emoji only when «ایموجی پریمیوم» is on (F3); otherwise every marker is its
   * plain emoji. Explicit payment icons stay in native keyboard rows and use the bot's
   * independent keyboard eligibility.
   */
  private async richScreen(
    scope: TenantContext,
    message: {
      readonly templateKey: TemplateKey;
      readonly values: TemplateValues;
      readonly buttons?: readonly CustomerButton[];
    },
    labelled: readonly TelegramButton[],
    decoration: AppearanceDecoration,
  ): Promise<{
    readonly blocks: RichBlock[];
    readonly inlineRows: Record<string, unknown>[][];
  } | null> {
    const mode = await this.richModeFor(scope);
    if (!mode.enabled) return null;
    /*
     * PR #295 review: building the rich screen re-renders the template (and its table
     * cells). Any failure there is a reason to send the ordinary message — which `send` /
     * `edit` already rendered — never a reason to fail the reply.
     */
    return this.bestEffort('build a rich message', null, () =>
      this.richScreenFor(scope, message, labelled, decoration, mode),
    );
  }

  private async richScreenFor(
    scope: TenantContext,
    message: {
      readonly templateKey: TemplateKey;
      readonly values: TemplateValues;
      readonly buttons?: readonly CustomerButton[];
    },
    labelled: readonly TelegramButton[],
    decoration: AppearanceDecoration,
    mode: RichMessageMode,
  ): Promise<{
    readonly blocks: RichBlock[];
    readonly inlineRows: Record<string, unknown>[][];
  } | null> {
    const renderer = this.templates;
    const marked =
      renderer.renderWithInstants === undefined
        ? await renderer.render(scope, message.templateKey, message.values)
        : (await renderer.renderWithInstants(scope, message.templateKey, message.values)).marked;
    const format = templateDefinition(message.templateKey).format;
    const premium = mode.premiumEmoji && mayCarryCustomEmoji(decoration);
    const decorated = decorateAppearance(marked, format, premium ? decoration : NO_DECORATION);
    const text = richBlocksFromText({
      text: decorated.text,
      html: format === 'TELEGRAM_HTML',
      entities: decorated.entities,
      customEmoji: premium,
      layout: RICH_SCREEN_LAYOUTS[message.templateKey] ?? {},
    });
    if (text === null) return null;
    // R5C-2 B2: a table only when «نمایش پلن‌ها به‌صورت جدول» is on; off is the plain list.
    const table =
      mode.planTable === true ? await this.planTable(scope, message.buttons ?? []) : null;
    const premiumKeyboard =
      mode.premiumEmoji && mayCarryCustomEmoji(keyboardAppearance(decoration));
    const layout = richButtonLayout(
      premiumKeyboard ? labelled : withoutButtonIcons(labelled, { keepExplicitIcons: true }),
    );
    return {
      blocks: [...text, ...(table === null ? [] : [table]), ...layout.blocks],
      inlineRows: layout.inline,
    };
  }

  /**
   * R4 PR-F (F2): the plan table — name | traffic | days | price — for the `catalog.product`
   * buttons that carry their plan's figures, compact for the phone. Every heading and cell is
   * a template (`bot.catalog.table_*`) except the name, which is the tenant's own data, and
   * the price, which is `formatMoney` like the button under it. Null when no button has
   * figures, which is every screen but the plan list.
   */
  private async planTable(
    scope: TenantContext,
    buttons: readonly CustomerButton[],
  ): Promise<RichBlock | null> {
    const plans = buttons.flatMap((button) =>
      'data' in button &&
      button.inline === 'catalog.product' &&
      button.planFacts !== undefined &&
      button.label.kind === 'TEXT' &&
      button.label.amount !== undefined
        ? [
            {
              title: button.label.text,
              amount: button.label.amount,
              facts: button.planFacts,
              personalDiscount: button.personalDiscount,
            },
          ]
        : [],
    );
    if (plans.length === 0) return null;
    const label = async (key: TemplateKey, values: TemplateValues = {}) =>
      appearanceFallbackText(await this.templates.render(scope, key, values));
    const header = [
      await label('bot.catalog.table_name_header'),
      await label('bot.catalog.table_traffic_header'),
      await label('bot.catalog.table_days_header'),
      await label('bot.catalog.table_price_header'),
    ];
    const rows: RichText[][] = [];
    for (const plan of plans) {
      const discount = plan.personalDiscount;
      rows.push([
        plan.title,
        await label('bot.catalog.table_traffic_cell', { traffic: plan.facts.trafficBytes }),
        await label('bot.catalog.table_days_cell', { durationDays: plan.facts.durationDays }),
        /*
         * R11 A9: a personally discounted plan's price cell — the price it replaces as a
         * real strikethrough (a rich message carries formatting, a button does not), the
         * discounted price the quote charges, and the tag.
         */
        discount === undefined
          ? formatMoney(plan.amount)
          : [
              { type: 'strikethrough', text: formatMoney(discount.listPrice) },
              ` ${formatMoney(plan.amount)} `,
              await this.personalDiscountTag(scope, discount.percent),
            ],
      ]);
    }
    return richTableBlock({ header, rows, compact: true });
  }

  /**
   * R4 PR-F (F1): `sendRichMessage` for one screen, or null when the ordinary send must run.
   *
   * Null for: the switch off, a text that does not convert, and a DEFINITE refusal — which is
   * logged once (`recordRichRefusal`) and then sent the ordinary way, the one resend the owner
   * allows. Anything else is returned as the message's answer and never resent: a timeout, a
   * 5xx or an unreadable answer may have delivered the rich message, and a 429 says the next
   * request will be refused too — the rule every send in this file keeps.
   */
  private async richSend(
    scope: TenantContext,
    message: CustomerMessage,
    token: string,
    labelled: readonly TelegramButton[],
    decoration: AppearanceDecoration,
  ): Promise<TelegramSendOutcome | null> {
    const screen = await this.richScreen(scope, message, labelled, decoration);
    if (screen === null) return null;
    const outcome = await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      method: 'sendRichMessage',
      body: richMessageBody({
        chatId: message.chatId,
        blocks: screen.blocks,
        inlineRows: screen.inlineRows,
        ...(message.replyToMessageId === undefined
          ? {}
          : { replyToMessageId: message.replyToMessageId }),
      }),
    });
    if (outcome.outcome !== 'FAILED_PERMANENT' || isUnavailableRecipient(outcome)) return outcome;
    await this.recordRichRefusal(scope, message, 'sendRichMessage', outcome.errorCode);
    return null;
  }

  /** R4 PR-F (F1): `editMessageText(rich_message)`, by the same rules as `richSend`. */
  private async richEdit(
    scope: TenantContext,
    message: CustomerEditMessage,
    token: string,
    labelled: readonly TelegramButton[],
    decoration: AppearanceDecoration,
  ): Promise<TelegramSendOutcome | null> {
    const screen = await this.richScreen(scope, message, labelled, decoration);
    if (screen === null) return null;
    const outcome = await telegramSend({
      token,
      apiBaseUrl: this.apiBaseUrl,
      timeoutMs: this.timeoutMs,
      method: 'editMessageText',
      body: editRichMessageBody({
        chatId: message.chatId,
        messageId: message.messageId,
        blocks: screen.blocks,
        inlineRows: screen.inlineRows,
      }),
    });
    if (
      outcome.outcome !== 'FAILED_PERMANENT' ||
      isMessageNotModified(outcome) ||
      isUnavailableRecipient(outcome)
    ) {
      return outcome;
    }
    await this.recordRichRefusal(scope, message, 'editMessageText', outcome.errorCode);
    return null;
  }

  /**
   * R4 PR-F: ONE error row per bot per hour for refused rich messages (`WINDOW`), so a
   * Telegram that refuses every one of them is a counter, not a storm. The code and the bot,
   * never Telegram's description, which can quote a chat id. Best effort: the screen is
   * still sent the ordinary way whatever happens to the log.
   */
  private async recordRichRefusal(
    scope: TenantContext,
    message: { readonly botInstanceId: BotInstanceId; readonly templateKey: TemplateKey },
    method: 'sendRichMessage' | 'editMessageText',
    errorCode: string,
  ): Promise<void> {
    const rich = this.rich;
    if (rich === undefined) return;
    await this.bestEffort(
      'record a refused rich message',
      undefined,
      () =>
        recordRichMessageRefusal(this.opsLog, rich.now(), scope, {
          botInstanceId: message.botInstanceId,
          templateKey: message.templateKey,
          method,
          errorCode,
        }),
      { botInstanceId: message.botInstanceId },
    );
  }

  /** The decoration for one bot's messages; a stand-in without a reader decorates nothing. */
  private async decorationFor(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
  ): Promise<AppearanceDecoration> {
    const appearance = this.appearance;
    if (appearance === undefined) return NO_DECORATION;
    // D4: eligibility that cannot be read is no eligibility — the message goes undecorated.
    return this.bestEffort('read the bot\u2019s decoration', NO_DECORATION, () =>
      appearance.decorationFor(scope, botInstanceId),
    );
  }

  /**
   * ONE Telegram call for a message that MAY carry decoration, and the one retry the
   * decoration is allowed.
   *
   * A definite refusal (4xx) of a decorated request is answered by the SAME request with
   * `plain = true` — the same text minus the custom emoji, and (round T) the same keyboard
   * minus its icons, every label and style kept — exactly once. An UNKNOWN outcome
   * (timeout, 5xx, an unreadable 2xx, a dropped connection) and a 429 are never retried:
   * Telegram may have delivered the first request, or has just said it will refuse the
   * next, and a second would be the duplicate every rule in this file exists to prevent.
   * "Message is not modified" is success and needs no retry. If the retry is refused too,
   * the decoration was not the cause and the second answer is the message's.
   *
   * If the retry lands, what the bot's shared custom-emoji state learns depends on what the
   * first request carried:
   *
   * - text decoration only — the decoration was the cause, as it has always been read: the
   *   condition is recorded and the bot's decoration is switched off until re-tested;
   * - a reply-keyboard icon (`iconed.kind === 'SLOT'`) — owner rule B5: the bot is switched
   *   off ONLY when the refusal is reliably a custom-emoji denial (`isCustomEmojiDenial`, the
   *   probe's own classifier). A generic 400 leaves the eligibility as it was; the operator is
   *   told the icons were dropped from that message, under the same per-bot condition, and
   *   nothing else changes;
   * - an inline button's operator-typed icon (`iconed.kind === 'RAW'`, Phase 2 Item 3) —
   *   NEVER switches the bot off, whatever the refusal says: the id was never proven, so a
   *   denial may only mean a wrong id (review B1 of PR #215). The operator is told which
   *   buttons' icons were dropped. A text decoration refused in the SAME message is then not
   *   learned either — an ambiguous refusal teaches nothing, and costs that message one retry.
   *
   * Either way the caller sends the rest of the message undecorated (`decorationRefused`),
   * so one send makes at most ONE retry.
   */
  private async deliverDecorated(
    scope: TenantContext,
    message: { readonly botInstanceId: BotInstanceId; readonly templateKey?: TemplateKey },
    textDecorated: boolean,
    request: (plain: boolean) => TelegramRequest,
    iconed: IconSource = false,
  ): Promise<{ readonly raw: TelegramSendOutcome; readonly decorationRefused: boolean }> {
    const first = await telegramSend(request(false));
    if (
      (!textDecorated && iconed === false) ||
      first.outcome !== 'FAILED_PERMANENT' ||
      isMessageNotModified(first) ||
      isUnavailableRecipient(first)
    ) {
      return { raw: first, decorationRefused: false };
    }
    const second = await telegramSend(request(true));
    if (second.outcome !== 'SUCCEEDED') return { raw: second, decorationRefused: false };
    const denied =
      iconed === false
        ? true
        : iconed.kind === 'RAW'
          ? false
          : isCustomEmojiDenial(first.errorMessage);
    /*
     * D4: the message is DELIVERED; what follows is best effort. Review N3: the eligibility
     * write goes FIRST and on its own, so an ops log that cannot be written does not leave
     * the bot decorating — every later message paying a refusal and a plain resend.
     */
    const appearance = this.appearance;
    if (denied && appearance !== undefined) {
      await this.bestEffort(
        'record the custom-emoji refusal',
        undefined,
        () =>
          appearance.recordRuntimeRefusal(
            scope,
            message.botInstanceId,
            iconed === false ? 'TEXT' : textDecorated ? 'BOTH' : 'KEYBOARD',
          ),
        { botInstanceId: message.botInstanceId },
      );
    }
    await this.bestEffort(
      'record a refused decoration',
      undefined,
      () =>
        this.opsLog.record(scope, {
          code: APPEARANCE_DECORATION_FAILED_CODE,
          severity: 'WARN',
          message: denied
            ? 'Telegram refused a message decorated with custom emoji and accepted it undecorated; ' +
              'the affected custom emoji surface is off until this bot passes an eligibility test.'
            : iconed !== false && iconed.kind === 'RAW'
              ? 'Telegram refused a message whose buttons carried premium icons and accepted ' +
                'it without them; check the custom emoji ids of those buttons. This bot\u2019s ' +
                'eligibility is unchanged: an icon id typed by an operator proves nothing about it.' +
                (iconed.categories.length > 0
                  ? ' Product categories\u2019 own icons (bot.category_icons) were among them.'
                  : '')
              : 'Telegram refused a message whose keyboard carried custom-emoji icons and accepted it ' +
                'without them; the refusal did not name custom emoji, so this bot\u2019s eligibility ' +
                'is unchanged.',
          dedupeKey: appearanceDecorationConditionKey(message.botInstanceId),
          context: {
            botInstanceId: message.botInstanceId,
            ...(message.templateKey === undefined ? {} : { templateKey: message.templateKey }),
            errorCode: first.errorCode,
            ...(iconed === false
              ? {}
              : {
                  keyboardIcons: true,
                  iconSource: iconed.kind,
                  eligibilityChanged: denied,
                  ...(iconed.kind === 'RAW'
                    ? iconed.reply === true
                      ? { replyKeyboard: true }
                      : { inlineButtons: [...iconed.keys] }
                    : {}),
                  // Phase 2 Item 2: which categories' own `before` ids to check.
                  ...(iconed.kind === 'RAW' && iconed.categories.length > 0
                    ? { categories: [...iconed.categories] }
                    : {}),
                }),
          },
        }),
      { botInstanceId: message.botInstanceId },
    );
    return { raw: second, decorationRefused: true };
  }

  /** Closes the decoration-failure condition, and only when there is one to close. */
  private async recordDecorationRecovery(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
  ): Promise<void> {
    const dedupeKey = appearanceDecorationConditionKey(botInstanceId);
    if (!(await this.conditions.conditionIsOpen(scope, dedupeKey))) return;
    await this.opsLog.record(scope, {
      code: APPEARANCE_DECORATION_OK_CODE,
      severity: 'INFO',
      message: 'A test message with custom emoji was accepted through this bot again.',
      context: { botInstanceId },
      recoversCode: APPEARANCE_DECORATION_FAILED_CODE,
      recoversDedupeKey: dedupeKey,
    });
  }

  /** A delivered send closes BOTH of this bot's conditions — the generic one and the token one. */
  private async recordRecovery(scope: TenantContext, botInstanceId: BotInstanceId): Promise<void> {
    for (const key of [
      customerSendConditionKey(botInstanceId),
      customerTokenConditionKey(botInstanceId),
    ]) {
      await this.bestEffort(
        'record the send recovery',
        undefined,
        () => this.recordRecoveryOf(scope, botInstanceId, key),
        { botInstanceId },
      );
    }
  }

  private async recordRecoveryOf(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
    dedupeKey: string,
  ): Promise<void> {
    if (!(await this.conditions.conditionIsOpen(scope, dedupeKey))) return;

    await this.opsLog.record(scope, {
      code: CUSTOMER_SEND_OK_CODE,
      severity: 'INFO',
      message: 'پاسخ‌های مشتریان از طریق این ربات دوباره به تلگرام می‌رسد.',
      context: { botInstanceId },
      recoversCode: CUSTOMER_SEND_FAILED_CODE,
      // Named, so recovering ONE bot does not mark every other bot's open
      // complaint resolved. The broad form is right only for a condition there
      // can be one of, and a tenant can run several bots.
      recoversDedupeKey: dedupeKey,
    });
  }
}

/**
 * A part after the first is sent only once the ones before it were delivered, so a later part
 * that never left this host is still a message the customer partly HAS: not `neverSent`.
 */
function afterPart(index: number, answer: ClassifiedOutcome): ClassifiedOutcome {
  if (index === 0) return answer;
  if (answer.sent.outcome === 'RATE_LIMITED' || answer.sent.outcome === 'REFUSED')
    return { ...answer, sent: { ...answer.sent, partiallyDelivered: true } };
  if (answer.sent.neverSent === undefined) return answer;
  const { neverSent: _partly, ...sent } = answer.sent;
  return { ...answer, sent };
}

/**
 * What the operator reads. One sentence per reason, all under one code.
 *
 * Separate from the context so the row's `message` stays a sentence about the
 * condition rather than a Telegram description verbatim — which can quote a chat
 * id, and this table is projected out of the database into an operations channel.
 */
const MESSAGE_FOR: Readonly<Record<SendFailureReason, string>> = {
  NO_BOT: 'A customer reply could not be sent: the bot instance has no usable token.',
  UNCERTAIN: 'A customer reply may or may not have been delivered; it was not retried.',
  NOT_SENT: 'No connection to Telegram could be made, so a customer reply was not sent.',
  REFUSED: 'Telegram refused a customer reply.',
  TOKEN_REJECTED:
    'Telegram rejected this bot\u2019s token (revoked or reissued in BotFather), so customer ' +
    'replies through it are refused. Replace the token on the bot\u2019s page in the Web Admin; ' +
    '`botctl telegram status` shows the same state.',
};

/**
 * R11 hotfix: a rendered TEMPLATE label with each of its Money values' text — exactly what the
 * renderer wrote for it, `formatMoney` — rewritten as `formatMoneyIsolated`. One pass, and only
 * where the match does not continue a figure, so an amount is never found inside a longer
 * number in the tenant's own title («180,000 تومان» stays whole for a price of 80,000). A
 * label whose override does not show the amount is returned as it is.
 */
function isolateRenderedMoney(text: string, values: TemplateValues): string {
  const amounts = new Map<string, string>();
  for (const value of Object.values(values)) {
    if (value !== undefined && isMoneyValue(value)) {
      amounts.set(formatMoney(value), formatMoneyIsolated(value));
    }
  }
  if (amounts.size === 0) return text;
  const alternatives = [...amounts.keys()].map((shown) =>
    shown.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'),
  );
  return text.replace(
    new RegExp(`(?<![\\d,.-])(?:${alternatives.join('|')})`, 'gu'),
    (shown) => amounts.get(shown) ?? shown,
  );
}
