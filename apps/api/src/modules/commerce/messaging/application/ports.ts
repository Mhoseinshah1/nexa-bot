import type { AppearanceSlot } from '@nexa/contracts';
import type {
  TenantMediaMimeType,
  AppearanceTestErrorCode,
  AppearanceTestOutcome,
  BotInstanceId,
  CustomerNotificationKind,
  CustomerNotificationState,
  EditableEmoji,
  InlineButtonKey,
  InlineButtonStyle,
  Money,
  PaymentMethodIdentity,
  TemplateKey,
  TemplateValues,
  TenantContext,
  UserId,
  SubscriptionFileMediaType,
  TicketReplyFileMimeType,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { CaptionEntity } from './caption-markup.js';
import type { AppearanceDecoration } from './appearance-render.js';

/**
 * What a button says.
 *
 * Two kinds, because there are two kinds of text on a button and only one of them is
 * ours. A label like "Confirm the order" is catalogue text and travels as a KEY, so a
 * tenant can reword it and `nexa-conventions` is not broken by a literal in a surface.
 * A product's title is the TENANT'S OWN DATA and has no key — it is the same string the
 * order snapshot copies, and routing it through the catalogue would mean inventing a
 * template key per product.
 *
 * `amount` exists so a catalogue button can read "Basic plan — 250,000 Toman" without a
 * caller formatting money itself. The formatting is the messenger's, using the shared
 * `formatMoney`, so a price on a button and a price in a message cannot be written two
 * different ways.
 */
export type CustomerButtonLabel =
  /**
   * A catalogue key, optionally with the values its placeholders declare. Values are
   * what lets a button carry a NAME and a FIGURE from the same catalogue as the body
   * (`bot.wallet.topup_method_gift_button`, `bot.service.list_item_button`); the
   * messenger renders them through the one resolver, so a tenant's override of the
   * button's key is honoured like any other.
   */
  | { readonly kind: 'TEMPLATE'; readonly key: TemplateKey; readonly values?: TemplateValues }
  | { readonly kind: 'TEXT'; readonly text: string; readonly amount?: Money }
  /**
   * An amount and NOTHING else, formatted by the messenger.
   *
   * The wallet top-up presets: the button IS the amount, with no name to put in front of
   * it. Its own member rather than `TEXT` with an empty string, because that would render
   * a leading separator — and because a label with no text is a different thing from a
   * label whose text is blank.
   */
  | { readonly kind: 'AMOUNT'; readonly amount: Money };

/**
 * Which row a button is drawn on.
 *
 * Buttons sharing a number sit side by side, in the order given; a button without one
 * gets a row to itself, which is what every button in this product did before the
 * manual-transfer invoice needed two copy controls above one action.
 *
 * Deliberately a number on the button rather than an array of arrays. Rows-of-rows would
 * have changed the shape every one of the twenty existing call sites passes, to express
 * a layout nineteen of them do not have.
 */
export type CustomerButtonRow = number;

/**
 * One inline-keyboard button that carries a ROUTE.
 *
 * `data` is Telegram's `callback_data`, which it caps at 64 BYTES — a real constraint
 * rather than a guideline, and the reason Phase 0 recorded that a bare UUID plus a route
 * prefix leaves nothing. The callers here send `<one letter>:<uuid>`, which is 38 bytes,
 * so an opaque reference table is not needed and is deliberately not introduced.
 */
export interface CustomerCallbackButton {
  readonly label: CustomerButtonLabel;
  readonly data: string;
  readonly row?: CustomerButtonRow;
  /** A service note preview displayed after the rendered list-label template. */
  readonly serviceNote?: string;
  /** Appearance identity taken from the offered method. The callback owns the route. */
  readonly paymentMethod?: PaymentMethodIdentity;
  /**
   * Batch 01 item 3: a style DERIVED from domain facts — a «سرویس‌های من» button's colour
   * from its service's shown status (`serviceDisplayStatus`). When present it is drawn
   * instead of the tenant's `bot.inline_buttons` style for this button: the owner's rule is
   * that this colour is never chosen by hand. Absent, the tenant's style applies as before.
   * Presentation only, like every style: never part of the route.
   */
  readonly derivedStyle?: InlineButtonStyle; /**
   * Owner spec §6: which registry button this is (`INLINE_BUTTONS`). The messenger draws its
   * STYLE from the tenant's `bot.inline_buttons`; the label is already the registry's
   * template (`inlineLabel`). Never part of the route: `data`, the URL or the copied text
   * are what a tap acts on, whatever this names. Absent on administrator buttons.
   */
  readonly inline?: InlineButtonKey;
  /**
   * UX Batch 01, item 2: the product category a `catalog.category` button opens. The
   * messenger draws that category's own colour (`bot.category_colors`) before the generic
   * category button's style (`categoryButtonStyleOf`) and, since Phase 2 Item 2, its own
   * decorations (`bot.category_icons`: a premium icon before, an ordinary emoji after).
   * Presentation only, exactly as `inline`: the route is `data`, whatever this names.
   */
  readonly category?: string;
  /**
   * R4 PR-F (F2): a `catalog.product` button's plan figures. In a rich message they are a
   * row of the plan table above the buttons (name | traffic | days | price); an ordinary
   * message ignores them. Presentation only: the route is `data`.
   */
  readonly resellerPercent?: string;
  readonly planFacts?: { readonly trafficBytes: bigint; readonly durationDays: number };
  /**
   * R11 A9: this line is listed with the customer's personal discount (R10 D3). The label
   * already carries the DISCOUNTED price — the total the line's quote charges, from
   * `PricingService.personalListPrices`. On the button the messenger writes that one price
   * in a left-to-right isolate and follows it with `bot.pricing.personal_discount_button_
   * suffix` («(20٪ تخفیف)»); a button never shows `listPrice` (R11 hotfix: a plain-text
   * strike broke the right-to-left label). The rich plan table's price cell draws
   * `listPrice` with a real strikethrough, then the discounted price and
   * `bot.pricing.personal_discount_tag`. Presentation only: the route is `data`, and the
   * price charged is the quote's, decided again there.
   */
  readonly personalDiscount?: { readonly listPrice: Money; readonly percent: number };
}

/**
 * One inline-keyboard button that COPIES a string to the customer's clipboard.
 *
 * Telegram's own `CopyTextButton` (Bot API 7.11). It carries no `callback_data` and
 * reaches no handler — the tap is handled entirely by the client — which is why it is a
 * separate shape rather than a flag on the one above: a copy button has no route, and a
 * type that let it have one would let a caller give it a destructive prefix.
 *
 * The alternative, a callback that replies with a message containing just the digits,
 * is what a bot does when the API has no copy button. It puts a second message in the
 * chat for every tap and leaves the customer scrolling past six identical card numbers.
 */
export interface CustomerCopyButton {
  readonly label: CustomerButtonLabel;
  /** What lands on the clipboard. Telegram caps it at 256 characters. */
  readonly copyText: string;
  readonly row?: CustomerButtonRow; /**
   * Owner spec §6: which registry button this is (`INLINE_BUTTONS`). The messenger draws its
   * STYLE from the tenant's `bot.inline_buttons`; the label is already the registry's
   * template (`inlineLabel`). Never part of the route: `data`, the URL or the copied text
   * are what a tap acts on, whatever this names. Absent on administrator buttons.
   */
  readonly inline?: InlineButtonKey;
}

/**
 * One inline-keyboard button that OPENS a link.
 *
 * Telegram's URL button: the client opens `url` and nothing reaches this installation,
 * so like the copy button it has no route and cannot be given a destructive prefix.
 * The messenger admits `https://` and `tg://` and refuses anything else with a
 * validation error: an `http://` link to a subscription is the credential over
 * plaintext, and a scheme Telegram does not open is a button that does nothing.
 */
export interface CustomerUrlButton {
  readonly label: CustomerButtonLabel;
  readonly url: string;
  readonly row?: CustomerButtonRow; /**
   * Owner spec §6: which registry button this is (`INLINE_BUTTONS`). The messenger draws its
   * STYLE from the tenant's `bot.inline_buttons`; the label is already the registry's
   * template (`inlineLabel`). Never part of the route: `data`, the URL or the copied text
   * are what a tap acts on, whatever this names. Absent on administrator buttons.
   */
  readonly inline?: InlineButtonKey;
}

/** Opens an authenticated Telegram Mini App from the bot's private chat. */
export interface CustomerWebAppButton {
  readonly label: CustomerButtonLabel;
  readonly webAppUrl: string;
  readonly row?: CustomerButtonRow;
  readonly inline?: InlineButtonKey;
}

export type CustomerButton =
  CustomerCallbackButton | CustomerCopyButton | CustomerUrlButton | CustomerWebAppButton;

/**
 * One message to one customer.
 *
 * The text is NOT here. A template key and its values are, because
 * `nexa-conventions` forbids a string literal in a surface and because the rendering
 * has to happen where the tenant's overrides live. A caller that could pass text would
 * be a caller that could bypass the catalogue.
 */
export interface CustomerMessage {
  /** Telegram's numeric chat id for a private chat — the customer's own id. */
  readonly chatId: string;
  readonly templateKey: TemplateKey;
  readonly values: TemplateValues;
  /**
   * Which bot to send from.
   *
   * Required, and never "the tenant's active bot". A customer wrote to a specific bot
   * and a reply from a different one arrives from an account they have never heard of —
   * which, for a tenant running a public bot and a reseller bot, leaks the relationship
   * between them. The notification transport's `activeTelegramBotForTenant` is correct for
   * operations messages and wrong for this.
   */
  readonly botInstanceId: BotInstanceId;
  /**
   * An inline keyboard, ONE BUTTON PER ROW.
   *
   * A single column rather than a grid: the labels are product titles in Persian and a
   * two-column layout truncates them at exactly the width where two plans stop being
   * distinguishable. Absent means no keyboard at all, which is not the same as an empty
   * one — Telegram renders an empty `inline_keyboard` as a message with a blank
   * attachment.
   */
  readonly buttons?: readonly CustomerButton[];
  /**
   * Attach the persistent main-menu keyboard, under the chat rather than on the message.
   *
   * A `ReplyKeyboardMarkup`, which is a different thing from `buttons`: it carries no
   * `callback_data` and therefore no identifier and no authority, it stays visible until
   * something replaces it, and a tap on it arrives as an ordinary text message. Only the
   * answer to `/start` sets it — see `PendingReply.keyboard`.
   *
   * Mutually exclusive with `buttons` in practice rather than by type: no reply carries
   * both today, and Telegram's `reply_markup` holds one or the other.
   */
  readonly keyboard?: CustomerReplyKeyboard;
  /**
   * Round N (F1): send this as a REPLY to one message of the same chat — the complete
   * receipt-review record under the review message whose caption could not hold it. Only the
   * first part of a split body carries it; `allow_sending_without_reply`, so a message
   * deleted in between costs the link and never the record.
   */
  readonly replyToMessageId?: number;
}

/**
 * WHICH persistent keyboard to draw.
 *
 * `MAIN_MENU` is every customer's. `MAIN_MENU_ADMIN` is the same rows with the
 * management-panel entry appended, and it is drawn only for a turn whose Telegram
 * account resolved to an ACTIVE administrator holding one of the panel's permissions.
 *
 * A variant rather than a boolean flag on the message, because the rows themselves stay
 * in `@nexa/contracts` where both the keyboard and the route map read them: a surface
 * that composed its own rows could draw a button nothing routes, which is the failure
 * the shared-catalogue comment on `send` states.
 *
 * Drawing the admin row is NOT authorization. Every action behind it re-checks its
 * permission server-side; this only decides what a person can see.
 */
export type MainMenuVariant = 'MAIN_MENU' | 'MAIN_MENU_ADMIN';

/**
 * Every persistent keyboard a reply may set: a main-menu variant, or (R11 B7)
 * `PHONE_REQUEST` — Telegram's contact button («📞 ارسال شمارهٔ من», `request_contact`) over
 * the cancel label that brings the main menu back. Both labels come from the SHARED
 * catalogue, like the management panel's row: the cancel label is routed by its text.
 */
/*
 * NEXA v095 PR-4: `PHONE_REQUIRED` — the bot-wide mandatory gate's keyboard, the contact button
 * alone (there is nothing to go back to); `PHONE_REQUEST_GATEWAY` — under a payment route that
 * needs a verified number, the contact button over «↩️ انتخاب درگاه دیگر».
 */
export type CustomerReplyKeyboard =
  MainMenuVariant | 'PHONE_REQUEST' | 'PHONE_REQUIRED' | 'PHONE_REQUEST_GATEWAY';

/** The reply keyboards whose first button is Telegram's contact button. */
export const PHONE_KEYBOARDS: ReadonlySet<CustomerReplyKeyboard> = new Set<CustomerReplyKeyboard>([
  'PHONE_REQUEST',
  'PHONE_REQUIRED',
  'PHONE_REQUEST_GATEWAY',
]);

/**
 * A file this installation already holds, sent on to somebody who may see it.
 *
 * Phase 5T: a receipt, forwarded to an administrator reviewing it. Carried by `fileId`,
 * which is what Telegram gave us when the customer uploaded it — so no byte is
 * downloaded, no URL is built, and the bot token never leaves the transport. A
 * `file_id` is scoped to the BOT that received it, which is why `botInstanceId` is
 * required and never "the tenant's active bot".
 */
export interface CustomerFileMessage {
  readonly chatId: string;
  readonly botInstanceId: BotInstanceId;
  /** Spec §7: `VIDEO` — a client app's tutorial, by the `file_id` the bot itself received. */
  readonly kind: 'PHOTO' | 'DOCUMENT' | 'VIDEO' | 'ANIMATION';
  /**
   * Where the bytes come from.
   *
   * `FILE_ID` is a file Telegram already holds for this bot — a receipt a customer
   * uploaded — and nothing is downloaded or re-uploaded to send it on. `BYTES` is a file
   * this installation rendered itself, a subscription QR code, and goes up as a
   * multipart upload. A union rather than two optional fields so a message cannot name
   * both, or neither.
   *
   * `mimeType` is closed: the two raster types `sendPhoto` accepts, and the vetted set a
   * panel's connection file is sent as (`SUBSCRIPTION_FILE_MEDIA_TYPES`, Package E). A
   * document of an arbitrary type is not something this product sends a customer.
   */
  readonly source: CustomerFileSource;
  /**
   * The caption, as a template key and its values — never text, for the reason
   * `CustomerMessage` gives: rendering happens where the tenant's overrides live, and the
   * format (and so the escaping) is the key's.
   *
   * Payment File 02 §10: the reviewer's receipt is ONE message, so the facts travel on the
   * image rather than in a second message beside it. Absent means a bare file, which is
   * what every further receipt of the same payment is.
   */
  readonly caption?: CustomerCaption;
  /**
   * R1: refuse a plain-text caption over Telegram's bound (`CAPTION_OVER_BOUND`) instead of
   * cutting it — for a caption that must arrive whole, like the referral invite whose link
   * is at its end. Absent keeps the cut every other caption is sized around.
   */
  readonly captionWhole?: true;
  /** An inline keyboard on the file, with `CustomerMessage.buttons`' rules. */
  readonly buttons?: readonly CustomerButton[];
  /** The persistent keyboard under the chat, as `CustomerMessage.keyboard`. Not beside `buttons`. */
  readonly keyboard?: CustomerReplyKeyboard;
}

/**
 * A file's caption: a template key and its values, rendered where the tenant's overrides
 * live, in the key's own format.
 *
 * Round N (F2): `markup` carries the formatting of ONE value — a provider's ready-made
 * caption read by `parseCaptionMarkup` into plain text and Telegram entities. The messenger
 * places the entities on that value inside the rendered caption (`placeCaptionEntities`),
 * and only for a PLAIN_TEXT key: an HTML key is parsed by Telegram, and the two cannot be
 * mixed on one caption.
 */
export interface CustomerCaption {
  readonly templateKey: TemplateKey;
  readonly values: TemplateValues;
  readonly markup?: {
    /** The placeholder whose value the entities describe. */
    readonly token: string;
    readonly entities: readonly CaptionEntity[];
  };
  /**
   * UX Batch 01 item 4: the caption used instead when this one renders to nothing — a
   * tenant's caption template whose every line named a fact the service does not have.
   * One level only; a fallback's own fallback is not read.
   */
  readonly fallback?: Omit<CustomerCaption, 'fallback'>;
  /**
   * Track 3 §2: a caption ALREADY rendered from `templateKey`'s declaration, by the one
   * renderer of that key (`renderConnectionFileCaption`) — a panel's own connection-file
   * caption template, which is a per-panel setting and not the key's resolved body, so
   * the messenger cannot render it again from the key. Sent as given: plain text and these
   * entities, within Telegram's bound already, never parsed as HTML. When present,
   * `values`, `markup` and `fallback` are not read.
   */
  readonly rendered?: {
    readonly text: string;
    readonly entities: readonly CaptionEntity[];
  };
}

/**
 * Round N (F2): an album — 2 to 10 uploaded files of one album class, sent as ONE
 * `sendMediaGroup` (`media-group.ts` plans them). No keyboard: Telegram's albums carry none.
 */
export interface CustomerMediaGroupMessage {
  readonly chatId: string;
  readonly botInstanceId: BotInstanceId;
  readonly items: readonly {
    readonly kind: 'PHOTO' | 'DOCUMENT';
    readonly source: Extract<CustomerFileSource, { readonly kind: 'BYTES' }>;
    readonly caption?: CustomerCaption;
  }[];
}

export type CustomerFileSource =
  | { readonly kind: 'FILE_ID'; readonly fileId: string }
  | {
      readonly kind: 'BYTES';
      readonly bytes: Uint8Array;
      readonly fileName: string;
      /*
       * The two raster types `sendPhoto` accepts, and the closed set a subscription file
       * is sent as (Package E) — each vetted in `@nexa/contracts`, never a provider's
       * string passed through.
       */
      readonly mimeType:
        | TenantMediaMimeType
        | SubscriptionFileMediaType
        // HF-A7: support's file on a ticket reply, from its own vetted allow-list.
        | TicketReplyFileMimeType;
    };

/**
 * Whether a customer-facing send landed.
 *
 * FOUR outcomes, and the two that are not `DELIVERED`/`REFUSED` are each the point.
 *
 * `UNKNOWN` means Telegram MAY have delivered it: a timeout, a 5xx, or a 2xx whose body
 * would not parse. Nothing retries it automatically, because a retried greeting is noise
 * and a retried "your service is ready" is a customer wondering which one is true. That
 * is the same third outcome `backup.ts` and `payment.ts` insist on.
 *
 * `RATE_LIMITED` used to be folded into `UNKNOWN` and must not be. A 429 is Telegram
 * DECLINING the request and telling us when to come back; it is not a send whose fate is
 * unknown. ADR 0030 §2 carries the argument and `docs/phase4h-audit.md` §6b the
 * consequence of the old grouping: a single rate limit parked a paid customer's
 * subscription link in `UNCONFIRMED`, which the delivery sweep never re-claims, until a
 * person noticed — and a 429 is what Telegram sends precisely when the most customers
 * are waiting.
 */
export type CustomerSendOutcome = 'DELIVERED' | 'REFUSED' | 'UNKNOWN' | 'RATE_LIMITED';

/**
 * What a send did, and how long to wait when Telegram said so.
 *
 * A result rather than a bare outcome, because `RATE_LIMITED` is the one answer that
 * carries a number nobody else can supply. `telegram-transport.test.ts` already states
 * the preference it serves: a back-off we invented would be ruder or slower than the
 * one the server asked for.
 *
 * `retryAfterMs` is present only with `RATE_LIMITED`, and even then only when Telegram
 * sent `parameters.retry_after` — it may omit it, and a caller must have its own floor.
 */
export interface CustomerSendResult {
  /** Telegram accepted a prefix. A refusal of a later part cannot authorize a whole-message replay. */
  readonly partiallyDelivered?: true;
  readonly outcome: CustomerSendOutcome;
  readonly retryAfterMs?: number;
  /**
   * Present only with `REFUSED`. A local formatting limit can be corrected before
   * sending. `RECIPIENT_UNAVAILABLE` is a definite Telegram rejection of this recipient.
   */
  readonly reason?: CustomerSendRefusal;
  /**
   * OPS-03. Present only with `UNKNOWN`, and only when the transport PROVED that no
   * connection to Telegram was made and no earlier part of the message was delivered: the
   * customer has nothing, and sending again cannot duplicate. A caller that does not read it
   * keeps treating the send as UNKNOWN, which is safe.
   */
  readonly neverSent?: true;
  /**
   * HF-A7: Telegram's handle for the file an upload delivered, read from its answer —
   * present only with `DELIVERED`, from `sendFile`, and only when the answer named one. It
   * is what lets the staged bytes be cleared once Telegram holds them.
   */
  readonly file?: { readonly fileId: string; readonly fileUniqueId: string };
  /**
   * R2: Telegram's id for the message a `send` or `sendFile` delivered (the LAST part of a
   * split text) — present only with `DELIVERED`, and only when the answer named one. It is
   * what lets a later turn edit that message in place instead of sending another.
   */
  readonly messageId?: number;
}

export interface GatewayTerminalEdit {
  readonly result: CustomerSendResult;
  readonly templateKey: TemplateKey;
  readonly values: TemplateValues;
}

/** R2: a message this bot sent, named for a keyboard removal or a deletion. */
export interface CustomerMessageRef {
  readonly chatId: string;
  readonly messageId: number;
  readonly botInstanceId: BotInstanceId;
}

/**
 * Reasons callers can act on. Recipient unavailability applies to this send only.
 */
export type CustomerSendRefusal =
  'CAPTION_OVER_BOUND' | 'NOT_EDITABLE' | 'TEXT_OVER_BOUND' | 'RECIPIENT_UNAVAILABLE';

/**
 * R3: one message a customer already has, rewritten in place — the service card after a
 * refresh, a disable or an enable.
 *
 * `messageId` is Telegram's id for the message in `chatId`, read from the callback that
 * tapped it or stored with the request that will change it. The text is a template key
 * and values, never text, for the reason `CustomerMessage` gives; `buttons` REPLACES the
 * message's keyboard (an empty list removes it).
 */
export interface CustomerEditMessage {
  readonly chatId: string;
  readonly messageId: number;
  readonly botInstanceId: BotInstanceId;
  readonly templateKey: TemplateKey;
  readonly values: TemplateValues;
  readonly buttons: readonly CustomerButton[];
  /**
   * Round N (F1): the edited body must arrive WHOLE. Over Telegram's bound it is refused
   * without a request — `CAPTION_OVER_BOUND` for a caption (never cut by `boundCaption`),
   * `TEXT_OVER_BOUND` for a text (never folded into `NOT_EDITABLE`) — so the caller can
   * choose an arrangement that loses nothing. Absent keeps the cut and the refusal as before.
   */
  readonly whole?: true;
}

/** A message given another picture (`editMessageMedia`), its caption and its keyboard. */
export interface CustomerMediaEditMessage extends CustomerEditMessage {
  readonly kind: 'PHOTO' | 'ANIMATION';
  readonly source: CustomerFileSource;
}

export interface CustomerMessenger {
  /**
   * Sends, and never throws for a send failure.
   *
   * A failure to greet a customer must not roll back the fact that they arrived, and a
   * thrown error on the webhook path becomes a non-2xx, which makes Telegram redeliver
   * the update — turning one failed send into an unbounded loop. So the outcome is
   * RETURNED and the caller decides, which for the webhook is "record it and answer
   * 200".
   */
  send(scope: TenantContext, message: CustomerMessage): Promise<CustomerSendResult>;

  /**
   * Sends a file: one Telegram already holds, by `file_id`, or bytes this installation
   * rendered, as an upload. With an optional caption template and inline keyboard.
   *
   * Same contract as `send`: it does not throw for a send failure, because a receipt
   * that could not be re-sent must not roll back or fail the turn that was showing it.
   * The reviewer's screen still carries the facts and the two decisions; the media is
   * the evidence beside them.
   *
   * A caption the messenger can tell Telegram would refuse is answered `REFUSED` with
   * a `reason`, without a request — see `CustomerSendRefusal`.
   */
  sendFile(scope: TenantContext, message: CustomerFileMessage): Promise<CustomerSendResult>;

  /**
   * Round N (F2): an album of uploaded files, as one `sendMediaGroup`. Same contract as
   * `sendFile`: never throws for a send failure, and the outcome is the album's — Telegram
   * delivers an album whole or not at all. Optional, so a stand-in written before it still
   * satisfies the port; a caller that finds it absent sends the files one by one.
   */
  sendMediaGroup?(
    scope: TenantContext,
    message: CustomerMediaGroupMessage,
  ): Promise<CustomerSendResult>;

  /**
   * R2 (v0.3.5 real-test items 3–5), beside R3's `edit` and on its rules: the receipt a
   * reviewer was sent is a FILE, whose CAPTION is what an edit changes (`editMessageCaption`)
   * — Telegram cannot turn a photo into a text message. Same outcomes as `edit`: DELIVERED
   * for "not modified", REFUSED `NOT_EDITABLE` for every definite refusal.
   */
  editCaption?(scope: TenantContext, message: CustomerEditMessage): Promise<CustomerSendResult>;

  /**
   * Gives a message this bot sent another picture, whether or not it had one. `edit`'s outcomes,
   * and `sendFile`'s `file`, so the caller can name the picture by `file_id` next time. The
   * caption goes whole or not at all: over the bound is REFUSED `CAPTION_OVER_BOUND`, unsent.
   */
  editMedia?(scope: TenantContext, message: CustomerMediaEditMessage): Promise<CustomerSendResult>;

  /**
   * R5C-2 B3: whether this tenant has «دکمه‌های داخل پیام» on, so a one-part screen's inline
   * buttons sit INSIDE its message. A caller that would otherwise put a screen's buttons under
   * a photo's caption asks, and sends the picture bare followed by the screen — a photo
   * caption cannot hold buttons inside the bubble. Optional; absent is `false`, today's shape.
   */
  buttonsInBubble?(scope: TenantContext): Promise<boolean>;

  /** R2: takes every button off a message this bot sent; its text stays. */
  clearButtons?(scope: TenantContext, message: CustomerMessageRef): Promise<CustomerSendResult>;

  /**
   * R2: deletes a message in a private chat — the customer's own typed answer to a wizard
   * step. Best effort: Telegram refuses a message older than 48 hours.
   */
  remove?(scope: TenantContext, message: CustomerMessageRef): Promise<CustomerSendResult>;

  /**
   * Stops the spinner on a tapped button. Best effort, and the outcome is not returned.
   *
   * Telegram spins the button until the bot answers the callback query, so NOT calling
   * this is a visible defect for several seconds on every tap. It is also purely
   * cosmetic: the durable work is already committed by the time this runs, and a
   * failure here must not change what the customer is told. So it cannot fail the turn
   * and has nothing to report — which is why it returns `void` rather than an outcome
   * nobody could act on.
   */
  acknowledge(
    scope: TenantContext,
    input: {
      readonly callbackQueryId: string;
      readonly botInstanceId: BotInstanceId;
      /**
       * R3: a short notice Telegram shows over the chat, as a template key — the refresh
       * button's failure, where the card must stay exactly as it was and a new message
       * would be the "intermediate" message the owner asked to remove.
       */
      readonly toast?: {
        readonly templateKey: TemplateKey;
        readonly values: TemplateValues;
        readonly showAlert?: true;
      };
    },
  ): Promise<void>;

  /**
   * R3: rewrites a message the customer already has (`editMessageText`). Never throws for
   * a send failure, like `send`.
   *
   * `DELIVERED` also when Telegram answers that the message already says exactly this —
   * a re-edit with the same content is the state asked for. `REFUSED` with
   * `NOT_EDITABLE` is every definite refusal (deleted, too old, not a text message, over
   * the bound): the caller's one fallback is to SEND the same content once as a new
   * message. `UNKNOWN` and `RATE_LIMITED` keep their meaning from `send`.
   *
   * Optional, so a stand-in written before R3 still satisfies the port; a caller that
   * finds it absent sends instead.
   */
  edit?(scope: TenantContext, message: CustomerEditMessage): Promise<CustomerSendResult>;
}

/**
 * Whether ONE bot instance's send-failure condition is still open.
 *
 * Declared here, by the consumer, rather than added to `OperationalConditionReader`
 * in the opslog module: this file already declares `CustomerTemplateRenderer` and
 * `BotInstanceTokenSource` as narrow ports for the same reason — a messenger that
 * held the whole operational-event reader could browse every tenant's operations
 * log, and a send path has no business being able to. `DrizzleOperationalConditionReader`
 * satisfies this structurally, so no adapter exists only to narrow it.
 *
 * The answer must come from the ROW, never from a field a process set on itself.
 * A process that remembers "I opened the condition" cannot resolve one it did not
 * open — a replica restart, or two replicas, and the condition stays open for ever
 * describing a failure that has ended. That exact defect is recorded on
 * `OperationalConditionReader` in the opslog module, where it was paid for once.
 */
export interface CustomerSendConditionReader {
  conditionIsOpen(scope: TenantContext, dedupeKey: string): Promise<boolean>;
}

/**
 * Premium UI: what the messenger may decorate a message with (`appearance-render.ts`).
 *
 * Declared here, by the consumer, as narrowly as `CustomerSendConditionReader` is: the
 * messenger needs three answers and must not be able to browse or edit a tenant's
 * appearance. The appearance module implements it over the slot rows and the bot's own
 * test result, behind a short cache.
 */
export interface AppearanceReader {
  /**
   * The decoration for a message THIS bot sends: the configured, switched-on slots — and
   * only when the bot's last eligibility test answered `SENT`. Anything else is
   * `NO_DECORATION`, so a bot nobody has tested draws the fallback emoji, never assumed.
   */
  decorationFor(scope: TenantContext, botInstanceId: BotInstanceId): Promise<AppearanceDecoration>;
  /**
   * Every configured, switched-on slot, whatever any bot's test said: what the test
   * message itself carries, because the test is how a bot's answer is found out.
   */
  configuredDecoration(scope: TenantContext): Promise<AppearanceDecoration>;
  /**
   * Telegram refused a decorated message from this bot and then accepted the same message
   * undecorated: the decoration was the cause. Recorded on the bot as a `REJECTED` test,
   * so decoration stops for it at once rather than costing every later message a refused
   * request and a retry — until an operator re-tests.
   */
  recordRuntimeRefusal(
    scope: TenantContext,
    botInstanceId: BotInstanceId,
    surface?: 'TEXT' | 'KEYBOARD' | 'BOTH',
  ): Promise<void>;
}

/**
 * Premium UI: what «ارسال پیام آزمایشی» found (`AppearanceService.sendTest`).
 *
 * Telegram's answer to a message that carried the tenant's configured custom emoji, as the
 * closed vocabulary the bot row stores — never the description, which can quote a chat id.
 * `decoratedSlots` is how many custom emoji the message carried; zero means the answer
 * proves nothing about eligibility, and the service refuses to send such a test.
 */
export interface AppearanceProbeResult {
  readonly outcome: AppearanceTestOutcome;
  readonly errorCode: AppearanceTestErrorCode | null;
  readonly decoratedSlots: number;
  readonly emojiIdCheck?: {
    readonly status: 'CHECKED' | 'UNAVAILABLE';
    readonly missingSlots: AppearanceSlot[];
    readonly missingButtonIds?: string[];
  };
}

export interface AppearanceProbeMessage {
  readonly chatId: string;
  readonly botInstanceId: BotInstanceId;
  readonly templateKey: TemplateKey;
  readonly verifyEmojiIds?: boolean;
  readonly buttonEmojiIds?: readonly string[];
  readonly testEmoji?: EditableEmoji;
}

/**
 * One queued customer notification, as the lane sees it.
 *
 * `ADR 0030` decides the lane and `customer_notifications` holds it. The producer's
 * half is `CustomerNotificationEnqueue`; everything else here belongs to the dispatcher.
 */
export interface CustomerNotificationRecord {
  readonly screenSettlingMs?: number;
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: UserId;
  readonly botInstanceId: BotInstanceId;
  readonly kind: CustomerNotificationKind;
  readonly subjectId: string;
  readonly state: CustomerNotificationState;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  readonly sendStartedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly createdAt: Date;
}

/** What a producer supplies. The id is the caller's, so it exists before the insert. */
export interface CustomerNotificationEnqueue {
  readonly id: string;
  readonly customerId: UserId;
  readonly botInstanceId: BotInstanceId;
  readonly kind: CustomerNotificationKind;
  readonly subjectId: string;
  /**
   * The earliest the dispatcher may try, when the PRODUCER already knows one.
   *
   * Absent or null means now, which is right for every background producer: the
   * fact became true and nobody has spoken to Telegram about it.
   *
   * The rate-limit fallback is the one that knows better. It exists because
   * Telegram answered the interactive reply 429 with a `retry_after`, and
   * queueing that fact with no floor lets the very next sweep — up to a minute
   * later, or immediately if one is already due — walk into the same refusal.
   * That costs a request Telegram already declined and lengthens the throttle
   * for every other message to that chat. The deadline it was given is the one
   * piece of knowledge the interactive path has and the lane does not.
   */
  readonly nextAttemptAt?: Date | null;
}

export interface CustomerNotificationRepository {
  /** An empty delivery queue may still need reminder accounting and alarm recovery. */
  sweepState?(scope: TenantContext, rateAt: Date | null): Promise<'PENDING' | 'RATE' | 'IDLE'>;
  /**
   * Queues one notification, inside the caller's transaction, and says whether it is new.
   *
   * `false` means `customer_notifications_subject_key` already holds one for this
   * (tenant, kind, subject) — a replay, a second worker replica, or a redelivered
   * outbox message. The caller does NOT treat that as an error: told-once is the
   * lane's contract and the constraint is what enforces it.
   *
   * `tx` is REQUIRED, not optional. A notification enqueued outside the transaction
   * that produced the fact is a notification that can exist without the fact, or the
   * fact without it, and both are the failure this lane was built to end.
   */
  enqueue(
    scope: TenantContext,
    input: CustomerNotificationEnqueue,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * Takes the notifications due now and leases them to this pass.
   *
   * `ServiceRepository.claimDeliveryDue` is the shape, including the part that is easy
   * to get wrong: a BLOCKED customer is excluded AT THE QUERY rather than skipped
   * afterwards, so a block pauses the lane and an unblock resumes it with no attempt
   * spent and nothing to remember.
   */
  claimDue(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
    tx?: unknown,
    /**
     * Round 4 PR-H: claim only the IMMEDIATE kinds, or only the reminders (the kinds quiet
     * hours hold), so the reminder ceiling can bound the second without touching the
     * first. Absent claims both, immediate first.
     */
    only?: 'IMMEDIATE' | 'QUIET',
    /**
     * Codex review of PR #296: kinds NOT to claim this pass — the reminders whose feature
     * flag is off. They stay queued, unclaimed, with no attempt spent.
     */
    exceptKinds?: readonly CustomerNotificationKind[],
  ): Promise<readonly CustomerNotificationRecord[]>;

  /** Stamps a send as in flight, in its own transaction, before it leaves. */
  markSendStarted(
    scope: TenantContext,
    id: string,
    now: Date,
    tx: TransactionScope,
    lease: Date | null,
  ): Promise<boolean>;

  /**
   * Records a resolved outcome. Spends one attempt.
   *
   * For a DEFINITE refusal that has not reached the ceiling the state stays `PENDING`
   * and `nextAttemptAt` carries the backoff; every other call names a terminal state.
   */
  record(
    scope: TenantContext,
    id: string,
    to: CustomerNotificationState,
    stamps: {
      readonly resolvedAt: Date | null;
      readonly nextAttemptAt: Date | null;
      /**
       * Round 11, B1: the plain text the customer was sent, for the mini app's notification
       * centre. Honoured only when `to` is `DELIVERED` — in the same statement, so a delivered
       * row and its words commit together and no other state ever carries any.
       */
      readonly renderedText?: string | null;
      /** Required for pre-send supersession. The lease belongs to the dispatcher. */
      readonly supersession?: { readonly lease: Date | null; readonly policyDisabled: boolean };
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;

  /**
   * R5A-2 (Codex, PR #306): resolves every UNCLAIMED `PENDING` row of the given kinds that
   * existed at `createdAtOrBefore` as `SUPERSEDED`, unsent, with `resolvedAt = now` and no
   * next attempt. Called from the settings write that turns the emergency switch OFF, in that
   * write's transaction, so that turning it off releases no backlog. A row already stamped as
   * sent is left to the dispatcher. Spends no attempt. Returns the number resolved.
   */
  supersedePendingOfKinds(
    scope: TenantContext,
    kinds: readonly CustomerNotificationKind[],
    createdAtOrBefore: Date,
    now: Date,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * Puts a claimed row back on the queue at `retryAt`: no attempt spent.
   *
   * Its own method rather than a flag on `record`, because the difference is exactly
   * the one ADR 0030 §2 exists to make and a boolean parameter is how it would be lost.
   * A 429 is Telegram declining to LOOK at the message, not an outcome about it, so the
   * attempt counter — which bounds refusals OF THIS MESSAGE — must not move.
   *
   * Two callers, and the second is why the name is about the effect rather than the
   * cause: a customer blocked between the claim and the contact lookup has an outcome
   * nobody observed either, and `claimDue` already declines to claim such a row at all.
   */
  deferUntil(
    scope: TenantContext,
    id: string,
    retryAt: Date,
    now: Date,
    tx: TransactionScope,
    settling?: { readonly lease: Date | null; readonly stamp: Date | null },
  ): Promise<boolean>;

  /**
   * HF-A9: holds a claimed REMINDER until its quiet window ends — `deferUntil`'s effect, no
   * attempt spent, plus the one mark that says WHY: `updated_at` is written equal to
   * `next_attempt_at`.
   *
   * No other write in this repository can leave the two equal with the row still waiting:
   * a claim, a stamp, a recorded outcome and every other put-back write `updated_at` as the
   * moment they ran and `next_attempt_at` as a later one (a lease, a backoff, a 429's
   * `retry_after`) or null. So the mark identifies a quiet-hours hold exactly, without a
   * column, and `releaseQuietHolds` touches nothing else.
   */
  holdUntil(scope: TenantContext, id: string, until: Date, tx: TransactionScope): Promise<boolean>;

  /**
   * HF-A9: brings quiet-hours holds forward to what the tenant's schedule says NOW.
   *
   * `holdUntil` stored the window's end as it was. An operator who shortens the window or
   * switches quiet hours off must not leave those rows waiting for the old end. Only rows
   * carrying `holdUntil`'s mark, of the given kinds, still `PENDING` and unstamped, and held
   * LATER than `releaseAt`:
   *
   * - `releaseAt` null (quiet hours off, or now outside the window): made due at once —
   *   `next_attempt_at` null, the mark cleared;
   * - otherwise (still inside a shorter window): re-held to `releaseAt`, the mark kept.
   *
   * A retry backoff, a 429's `retry_after`, a blocked customer's pause and an unsupported
   * kind's put-back carry no mark and are never touched. Updates at most `limit` unlocked
   * rows per pass. Locked holds can be brought forward on a later pass.
   */
  releaseQuietHolds(
    scope: TenantContext,
    kinds: readonly CustomerNotificationKind[],
    releaseAt: Date | null,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * Resolves sends handed to Telegram by a process that then died, to `UNCONFIRMED`.
   *
   * `ServiceRepository.reapStrandedSends` for this lane. No attempt is spent either
   * way: an attempt means an outcome somebody observed, and nobody observed this one.
   */
  reapStranded(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number>;

  /**
   * Resolves one queued, UNSENT notification to `SUPERSEDED` without claiming it, spending
   * no attempt — nothing was tried. Named by `(kind, subject)`, which
   * `customer_notifications_subject_key` makes one row.
   *
   * For the precondition sweep (`NotificationSubjectReader.lapsedSubjects`): a row
   * `claimDue` will never hand out — its customer is blocked — must still stop being
   * QUEUED once its fact has lapsed. Conditional on `PENDING` AND no `send_started_at`, so a
   * row another pass has already handed to Telegram is never rewritten; a row merely
   * leased is, and that pass's `markSendStarted` then moves nothing and it sends nothing.
   */
  supersedeUnsent(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    subjectId: string,
    now: Date,
    tx: TransactionScope,
    claim?: { id: string; lease: Date | null },
  ): Promise<boolean>;
}
