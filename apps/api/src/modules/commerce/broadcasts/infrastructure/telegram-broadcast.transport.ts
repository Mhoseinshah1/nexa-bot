import {
  APPEARANCE_SLOT_FALLBACKS,
  BROADCAST_BODY_DEFINITION,
  broadcastActionCallbackData,
  broadcastButtonFallbackLabel,
  isBroadcastActionButton,
  isSourcedBroadcastKind,
  type BroadcastButton,
  type BotInstanceId,
  type BroadcastContentKind,
  type OperationalEventRecorder,
  type TemplateKey,
  type TemplateValues,
  type TenantContext,
} from '@nexa/contracts';
import { renderTemplateBody, type TemplatePresentation } from '@nexa/i18n';
import {
  plainTableText,
  richBlocksFromText,
  richButtonLayout,
  richMessageBody,
} from '../../../../infrastructure/telegram/rich-message.js';
import {
  recordRichMessageRefusal,
  type RichMessageSupport,
} from '../../messaging/application/rich-messages.js';
import {
  telegramButtonMarkup,
  telegramSend,
  textMessageBody,
  type TelegramButton,
  type TelegramRequest,
  type TelegramSendOutcome,
} from '../../../../infrastructure/telegram/send-message.js';
import {
  TELEGRAM_CAPTION_MAX,
  TELEGRAM_MESSAGE_MAX,
} from '../../messaging/application/message-split.js';
import type {
  BotInstanceTokenSource,
  CustomerTemplateRenderer,
} from '../../messaging/infrastructure/telegram-customer-messenger.js';
import {
  appearanceFallbackText,
  decorateAppearance,
  keyboardAppearance,
  mayCarryCustomEmoji,
  NO_DECORATION,
  type AppearanceDecoration,
  type DecoratedText,
} from '../../messaging/application/appearance-render.js';
import type { TelegramOutboundAppearance } from '../../messaging/infrastructure/telegram-outbound-appearance.js';
import type {
  BroadcastDeliverRequest,
  BroadcastPinResult,
  BroadcastRenderRequest,
  BroadcastRenderResult,
  BroadcastSendResult,
  BroadcastTransport,
  RecipientFacts,
} from '../application/ports.js';

/**
 * One recipient's broadcast body, from the explicit placeholder catalogue
 * (`BROADCAST_BODY_DEFINITION`) and the facts read for THAT recipient at send time — the one
 * renderer, so a test of every placeholder is a test of what is sent. An absent fact drops its
 * line; `{phone}` with no number on the row renders empty (the owner's "empty otherwise").
 */
export function renderBroadcastBody(
  body: string,
  facts: RecipientFacts,
  presentation?: TemplatePresentation,
): string {
  const values: Record<string, TemplateValues[string]> = {};
  if (facts.firstName !== null) values.firstName = facts.firstName;
  if (facts.username !== null) values.username = facts.username;
  if (facts.walletBalance !== null) values.walletBalance = facts.walletBalance;
  // R4 A6.
  if (facts.telegramId !== undefined && facts.telegramId !== null)
    values.telegramId = facts.telegramId;
  if (facts.phone !== undefined) values.phone = facts.phone ?? '';
  if (facts.servicesTotal !== undefined) values.servicesTotal = facts.servicesTotal;
  if (facts.servicesActive !== undefined) values.servicesActive = facts.servicesActive;
  if (facts.today !== undefined) values.today = facts.today;
  return renderTemplateBody(BROADCAST_BODY_DEFINITION, body, values, undefined, presentation);
}

/** The kinds sent from bytes this installation holds. */
type MediaKind = Exclude<BroadcastContentKind, 'TEXT' | 'FORWARD' | 'COPY'>;
const METHOD: Readonly<Record<MediaKind, 'sendPhoto' | 'sendVideo' | 'sendDocument'>> = {
  PHOTO: 'sendPhoto',
  VIDEO: 'sendVideo',
  DOCUMENT: 'sendDocument',
};
const FIELD: Readonly<Record<MediaKind, 'photo' | 'video' | 'document'>> = {
  PHOTO: 'photo',
  VIDEO: 'video',
  DOCUMENT: 'document',
};

/**
 * Telegram's answers that mean the CHAT cannot be reached — the customer blocked the bot,
 * deleted their account, or never opened a chat — as opposed to a message refused on its
 * merits. Matched on Telegram's description, which is read here and never stored: the
 * recipient row keeps only the transport code.
 */
const UNREACHABLE_DESCRIPTIONS =
  /chat not found|user is deactivated|bot was blocked|bot can't initiate|peer_id_invalid|user not found/i;

/**
 * D2-F1 (roadmap C1). On a FORWARD or COPY the request names TWO chats — the recipient
 * (`chat_id`) and the source (`from_chat_id`) — and Telegram's "chat not found" /
 * `PEER_ID_INVALID` does not say which. When it is the SOURCE (a channel the recipient's bot is
 * not in), calling it the recipient's unreachability would be final and wrong for every
 * recipient of that bot. So on a sourced send these two answers are a refusal: FAILED with the
 * transport's code, shown per bot, and re-queueable once the bot can reach the source. The
 * answers that can only be about the recipient (blocked, deactivated, never started) stay
 * UNREACHABLE.
 */
const AMBIGUOUS_ON_SOURCED_SEND = /chat not found|peer_id_invalid/i;

/**
 * A button that can be sent: an in-bot action is a closed code (R4 A6) and always can; a URL
 * button's link is parsed for real, since the contract's pattern has no URL parser to call.
 */
function openable(button: BroadcastButton): boolean {
  if (isBroadcastActionButton(button)) return true;
  try {
    const parsed = new URL(button.url);
    return parsed.protocol === 'https:' || parsed.protocol === 'tg:';
  } catch {
    return false;
  }
}

/**
 * One broadcast button as the transport sends it: a link opens its URL; an in-bot action
 * carries `bc:<ACTION>` as `callback_data`, which the Telegram surface turns into the SAME
 * command its main-menu entry is (R4 A6). Mixed freely in one keyboard, one per row.
 */
export function broadcastTelegramButton(
  button: BroadcastButton,
  decoration: AppearanceDecoration = NO_DECORATION,
): TelegramButton {
  const slot = button.appearanceSlot;
  const glyph = slot === undefined ? undefined : APPEARANCE_SLOT_FALLBACKS[slot];
  const keyboard = keyboardAppearance(decoration);
  const customId = mayCarryCustomEmoji(keyboard) ? button.customEmojiId : undefined;
  const slotId = slot === undefined ? undefined : keyboard.customEmoji.get(slot);
  const label = broadcastButtonFallbackLabel(button);
  const id = customId ?? slotId;
  const iconText =
    button.customEmojiId !== undefined && button.customEmojiFallback !== undefined
      ? button.label
      : glyph !== undefined && label !== glyph
        ? label.slice(glyph.length + 1)
        : label;
  const visual =
    id === undefined || (customId === undefined && label === glyph)
      ? { text: label }
      : { text: iconText, iconCustomEmojiId: id, fallbackText: label };
  const styled = {
    ...visual,
    ...(button.style === undefined || button.style === 'default' ? {} : { style: button.style }),
  };
  return isBroadcastActionButton(button)
    ? { ...styled, data: broadcastActionCallbackData(button.action) }
    : { ...styled, url: button.url };
}

/**
 * The broadcast lane's Telegram transport (round N, B1).
 *
 * Its own class rather than `TelegramCustomerMessenger.send`, because a broadcast's text is
 * the OPERATOR's, not a template key: it is rendered here against the explicit placeholder
 * catalogue (`BROADCAST_BODY_DEFINITION`) by the one renderer (`renderTemplateBody`) and then
 * wrapped in the tenant's `bot.broadcast.message` template. Everything about the HTTP call is
 * still `telegramSend`'s — the timeout, `redirect: 'error'`, the retryable/permanent
 * taxonomy — and the token is the one of the bot the recipient wrote to.
 *
 * Plain text only, deliberately: an operator's HTML that Telegram cannot parse would be a 400
 * for every recipient of a fifty-thousand-chat send.
 */
export class TelegramBroadcastTransport implements BroadcastTransport {
  constructor(
    private readonly templates: CustomerTemplateRenderer,
    private readonly bots: BotInstanceTokenSource,
    private readonly apiBaseUrl: string,
    private readonly timeoutMs: number,
    /**
     * R4 A6: the tenant's zone and calendar, so `{today}` is the Jalali date in the tenant's
     * zone. Absent (an older wiring), the renderer's own default presentation applies.
     */
    private readonly presentations?: {
      presentationFor(scope: TenantContext): Promise<TemplatePresentation>;
    },
    /**
     * R5C-2 B2/B3: «دکمه‌های داخل پیام». With it on, a TEXT broadcast is sent through the same
     * rich blocks every other inline-button screen uses — its buttons INSIDE the message and a
     * hand-written table as a table block. Absent, or off, it is the ordinary message it
     * always was, with any table as plain lines.
     */
    private readonly rich?: RichMessageSupport,
    /**
     * A rich request Telegram refuses (400) and the ordinary resend delivers is recorded as
     * the customer messenger records it — the same code, once per bot per hour — so a tenant
     * whose broadcasts are silently falling back is visible. Best effort.
     */
    private readonly opsLog?: OperationalEventRecorder,
    private readonly outboundAppearance?: TelegramOutboundAppearance,
  ) {}

  /** The tenant's switch, remembered for a minute: a broadcast asks once per recipient. */
  private readonly bubbleCache = new Map<
    string,
    { readonly until: number; readonly mode: { enabled: boolean; premiumEmoji: boolean } }
  >();

  private async bubbleMode(scope: TenantContext) {
    const rich = this.rich;
    const disabled = { enabled: false, premiumEmoji: false };
    if (rich === undefined) return disabled;
    const now = rich.now().getTime();
    const key = String(scope.tenantId);
    const cached = this.bubbleCache.get(key);
    if (cached !== undefined && cached.until > now) return cached.mode;
    // Unreadable is off: today's behaviour, never a failed broadcast.
    const mode = await rich.modeFor(scope).catch(() => disabled);
    this.bubbleCache.set(key, { until: now + 60_000, mode });
    return mode;
  }

  private async recordRefusal(
    scope: TenantContext,
    botInstanceId: string,
    errorCode: string,
  ): Promise<void> {
    const { opsLog, rich } = this;
    if (opsLog === undefined || rich === undefined) return;
    try {
      await recordRichMessageRefusal(opsLog, rich.now(), scope, {
        botInstanceId: botInstanceId as BotInstanceId,
        templateKey: 'bot.broadcast.message' as TemplateKey,
        method: 'sendRichMessage',
        errorCode,
      });
    } catch {
      // The broadcast is still delivered the ordinary way whatever happens to the log.
    }
  }

  async render(
    scope: TenantContext,
    request: BroadcastRenderRequest,
  ): Promise<BroadcastRenderResult> {
    if (isSourcedBroadcastKind(request.contentKind)) {
      /*
       * Round N close (§C): nothing is rendered. `forwardMessage` sends the message as it
       * is and takes no keyboard; `copyMessage` keeps the original caption when none is
       * given and may carry an inline keyboard (Bot API 10.3).
       */
      if (request.source === null) return { ok: false, errorCode: 'broadcast.source_required' };
      if (request.contentKind === 'FORWARD' && request.buttons.length > 0) {
        return { ok: false, errorCode: 'broadcast.source_content_invalid' };
      }
      if (!request.buttons.every(openable)) {
        return { ok: false, errorCode: 'broadcast.button_invalid' };
      }
      return {
        ok: true,
        rendered: {
          contentKind: request.contentKind,
          text: '',
          buttons: request.buttons,
          source: request.source,
        },
      };
    }
    const own = renderBroadcastBody(
      request.body,
      request.facts,
      await this.presentations?.presentationFor(scope),
    );
    const text =
      request.contentKind !== 'TEXT' && own.trim().length === 0
        ? ''
        : await this.templates.render(scope, 'bot.broadcast.message', { message: own });
    const plain = appearanceFallbackText(text);
    if (request.contentKind === 'TEXT') {
      if (plain.trim().length === 0) return { ok: false, errorCode: 'broadcast.text_empty' };
      if (plain.length > TELEGRAM_MESSAGE_MAX) {
        return { ok: false, errorCode: 'broadcast.text_over_bound' };
      }
    } else if (plain.length > TELEGRAM_CAPTION_MAX) {
      return { ok: false, errorCode: 'broadcast.caption_over_bound' };
    }
    if (!request.buttons.every(openable)) {
      return { ok: false, errorCode: 'broadcast.button_invalid' };
    }
    return {
      ok: true,
      rendered: { contentKind: request.contentKind, text, buttons: request.buttons, source: null },
    };
  }

  async deliver(
    scope: TenantContext,
    request: BroadcastDeliverRequest,
  ): Promise<BroadcastSendResult> {
    const token = await this.bots.tokenForBotInstance(scope, request.botInstanceId as never);
    if (token === null) return { outcome: 'BOT_UNAVAILABLE', errorCode: 'broadcast.no_bot' };
    const { rendered } = request;
    const base = { token, apiBaseUrl: this.apiBaseUrl, timeoutMs: this.timeoutMs };
    const botId = request.botInstanceId as BotInstanceId;
    const appearance = this.outboundAppearance;
    const configuredButtons = rendered.buttons.some(
      (button) => button.appearanceSlot !== undefined || button.customEmojiId !== undefined,
    );
    const decoration =
      appearance === undefined || (!configuredButtons && !rendered.text.includes('{icon:'))
        ? NO_DECORATION
        : await appearance.decorationFor(scope, botId, 'BROADCAST');
    const ordinaryButtons = rendered.buttons.map((button) => broadcastTelegramButton(button));
    const decoratedButtons = configuredButtons
      ? rendered.buttons.map((button) => broadcastTelegramButton(button, decoration))
      : ordinaryButtons;
    const hasButtonIcons = decoratedButtons.some(
      (button) => button.iconCustomEmojiId !== undefined,
    );
    const ordinaryText = plainTableText(rendered.text);
    const sendOrdinary = (
      build: (text: DecoratedText, buttons: readonly TelegramButton[]) => TelegramRequest,
    ) =>
      appearance === undefined
        ? telegramSend(
            build(decorateAppearance(ordinaryText, 'PLAIN_TEXT', NO_DECORATION), ordinaryButtons),
          )
        : appearance.send(
            'BROADCAST',
            botId,
            ordinaryText,
            'PLAIN_TEXT',
            decoration,
            (text, useIcons) => build(text, useIcons ? decoratedButtons : ordinaryButtons),
            hasButtonIcons,
          );
    if (isSourcedBroadcastKind(rendered.contentKind)) {
      const source = rendered.source;
      if (source === null) {
        return { outcome: 'REFUSED', errorCode: 'broadcast.source_required' };
      }
      /*
       * `forwardMessage(chat_id, from_chat_id, message_id)` returns the sent Message;
       * `copyMessage(chat_id, from_chat_id, message_id[, reply_markup])` returns a MessageId.
       * Both carry `message_id`, which `telegramSend` reads for the pin. The source chat id
       * is a number or an `@username`, passed as the string it was given: Telegram accepts
       * either form for `from_chat_id`.
       */
      return classify(
        await sendOrdinary((_text, buttons) => ({
          ...base,
          method: rendered.contentKind === 'FORWARD' ? 'forwardMessage' : 'copyMessage',
          body: {
            chat_id: request.chatId,
            from_chat_id: source.chatId,
            message_id: source.messageId,
            ...(buttons.length === 0 || rendered.contentKind === 'FORWARD'
              ? {}
              : { reply_markup: { inline_keyboard: telegramButtonMarkup(buttons) } }),
          },
        })),
        { sourced: true },
      );
    }
    if (rendered.contentKind === 'TEXT') {
      const mode = await this.bubbleMode(scope);
      const richText = decorateAppearance(
        rendered.text,
        'PLAIN_TEXT',
        mode.premiumEmoji ? decoration : NO_DECORATION,
      );
      const blocks = mode.enabled
        ? richBlocksFromText({
            text: richText.text,
            html: false,
            entities: richText.entities,
            customEmoji: mode.premiumEmoji,
          })
        : null;
      if (blocks !== null) {
        const layout = richButtonLayout(mode.premiumEmoji ? decoratedButtons : ordinaryButtons);
        const first = await telegramSend({
          ...base,
          method: 'sendRichMessage',
          body: richMessageBody({
            chatId: request.chatId,
            blocks: [...blocks, ...layout.blocks],
            inlineRows: layout.inline,
          }),
        });
        if (first.outcome !== 'FAILED_PERMANENT' || first.errorCode !== 'telegram.rejected.400') {
          return classify(first);
        }
        await this.recordRefusal(scope, request.botInstanceId, first.errorCode);
      }
      return classify(
        await sendOrdinary(({ text, entities }, buttons) => ({
          ...base,
          body: textMessageBody({
            chatId: request.chatId,
            text,
            entities,
            html: false,
            buttons,
          }),
        })),
      );
    }
    const kind = rendered.contentKind;
    const media = request.media;
    if (media === null) return { outcome: 'REFUSED', errorCode: 'broadcast.media_unavailable' };
    return classify(
      await sendOrdinary(({ text, entities }, buttons) => {
        const markup = buttons.length === 0 ? null : telegramButtonMarkup(buttons);
        const replyMarkup = markup === null ? {} : { reply_markup: { inline_keyboard: markup } };
        if (media.kind === 'FILE_ID') {
          return {
            ...base,
            method: METHOD[kind],
            body: {
              chat_id: request.chatId,
              [FIELD[kind]]: media.fileId,
              ...(text.length > 0 ? { caption: text } : {}),
              ...(entities.length > 0 ? { caption_entities: entities } : {}),
              ...replyMarkup,
            },
          };
        }
        const fields: Record<string, string> = { chat_id: request.chatId };
        if (text.length > 0) fields.caption = text;
        if (entities.length > 0) fields.caption_entities = JSON.stringify(entities);
        if (markup !== null) fields.reply_markup = JSON.stringify(replyMarkup.reply_markup);
        return {
          ...base,
          method: METHOD[kind],
          multipart: {
            fields,
            file: {
              field: FIELD[kind],
              fileName: media.fileName,
              mimeType: media.mimeType,
              bytes: media.bytes,
            },
          },
        };
      }),
    );
  }

  /**
   * ONE `pinChatMessage` (round N close, §C): "In private chats … all non-service messages
   * can be pinned" without any right (Bot API 10.3), so a bot that could send here can pin
   * here. `disable_notification` is passed although "notifications are always disabled in
   * channels and private chats", so the intent is on the wire whatever chat this is.
   */
  async pin(
    scope: TenantContext,
    request: {
      readonly chatId: string;
      readonly botInstanceId: string;
      readonly messageId: number;
    },
  ): Promise<BroadcastPinResult> {
    const token = await this.bots.tokenForBotInstance(scope, request.botInstanceId as never);
    if (token === null) return { outcome: 'FAILED', errorCode: 'broadcast.no_bot' };
    return classifyPin(
      await telegramSend({
        token,
        apiBaseUrl: this.apiBaseUrl,
        timeoutMs: this.timeoutMs,
        method: 'pinChatMessage',
        body: {
          chat_id: request.chatId,
          message_id: request.messageId,
          disable_notification: true,
        },
      }),
    );
  }
}

/**
 * A pin's answer. One attempt, so a 429 is this attempt's FAILURE (the bot is not held: the
 * pin is not the send, and a rate-limited pin must not stall thousands of sends); a timeout
 * or 5xx may have pinned and is UNKNOWN; anything readable is FAILED with its code.
 */
export function classifyPin(outcome: TelegramSendOutcome): BroadcastPinResult {
  if (outcome.outcome === 'SUCCEEDED') return { outcome: 'PINNED' };
  const code = outcome.errorCode.slice(0, 100);
  if (outcome.outcome === 'FAILED_RETRYABLE' && code !== 'telegram.rate_limited') {
    return { outcome: 'UNKNOWN', errorCode: code };
  }
  return { outcome: 'FAILED', errorCode: code };
}

/**
 * The transport's answer, in the lane's vocabulary. A 429 is recognised by its code, not by
 * the presence of `retry_after` (Telegram may omit it); every other retryable failure MAY have
 * been delivered and is UNKNOWN; a 401 is the bot, not the message.
 */
export function classify(
  outcome: TelegramSendOutcome,
  request: { readonly sourced: boolean } = { sourced: false },
): BroadcastSendResult {
  if (outcome.outcome === 'SUCCEEDED') {
    return {
      outcome: 'SENT',
      ...(outcome.file === undefined ? {} : { fileId: outcome.file.fileId }),
      ...(outcome.messageId === null ? {} : { messageId: outcome.messageId }),
    };
  }
  if (outcome.outcome === 'FAILED_RETRYABLE') {
    if (outcome.errorCode === 'telegram.rate_limited') {
      return outcome.retryAfterMs === undefined
        ? { outcome: 'RATE_LIMITED' }
        : { outcome: 'RATE_LIMITED', retryAfterMs: outcome.retryAfterMs };
    }
    return { outcome: 'UNKNOWN', errorCode: outcome.errorCode.slice(0, 100) };
  }
  const code = outcome.errorCode.slice(0, 100);
  if (code === 'telegram.rejected.401' || code === 'telegram.rejected.404') {
    return { outcome: 'BOT_UNAVAILABLE', errorCode: code };
  }
  // D2-F1: on a forward or copy, an answer that may name the SOURCE chat is not the
  // recipient's unreachability (see AMBIGUOUS_ON_SOURCED_SEND).
  if (request.sourced && AMBIGUOUS_ON_SOURCED_SEND.test(outcome.errorMessage)) {
    return { outcome: 'REFUSED', errorCode: code };
  }
  if (code === 'telegram.rejected.403' || UNREACHABLE_DESCRIPTIONS.test(outcome.errorMessage)) {
    return { outcome: 'UNREACHABLE', errorCode: code };
  }
  return { outcome: 'REFUSED', errorCode: code };
}
