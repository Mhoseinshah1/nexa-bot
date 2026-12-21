import type {
  BotInstanceId,
  NotificationTransportKind,
  ScopeContext,
  TenantId,
} from '@nexa/contracts';
import { asId } from '@nexa/contracts';
import type {
  NotificationTransport,
  OutboundMessage,
  TransportResult,
} from '../application/ports.js';
import {
  chatAccessProblemOf,
  isMissingForumTopicError,
  telegramSend,
  textMessageBody,
  type TelegramSendOutcome,
} from '../../../../infrastructure/telegram/send-message.js';

import {
  decorateAppearance,
  NO_DECORATION,
  type DecoratedText,
} from '../../../commerce/messaging/application/appearance-render.js';
import {
  markOperationsIcons,
  type TelegramOutboundAppearance,
} from '../../../commerce/messaging/infrastructure/telegram-outbound-appearance.js';

/**
 * Where the sending credential comes from.
 *
 * Narrow on purpose: this transport needs one token and must not acquire the
 * ability to read anything else about a bot instance.
 */
export interface BotTokenSource {
  activeTelegramBotForTenant(
    scope: ScopeContext,
  ): Promise<{ readonly id: BotInstanceId; readonly token: string } | null>;
  /**
   * WP-A4: one named bot's token — the bot that was added to the operations log group.
   * Null when it is not an ACTIVE bot of this tenant.
   */
  tokenForBotInstance(scope: ScopeContext, botInstanceId: BotInstanceId): Promise<string | null>;
}

/**
 * Sends an operational message through the tenant's Telegram bot.
 *
 * A real sender. Operational notifications go to the people running the
 * installation, over a bot this installation already owns, so nothing here needs
 * any of the customer-facing Telegram functionality that later phases will
 * build. What it deliberately does NOT do is anything else: no keyboards, no
 * conversations, no customer messaging.
 *
 * Rate limits are treated as real even though no phase of the investigation
 * found any handling of them in the legacy system — every phase was UI-only, so
 * that is NOT_EXPOSED rather than proven absent, and a 429 is not a reason to
 * find out the hard way. A `retry_after` from Telegram is honoured verbatim in
 * preference to any back-off we would have computed.
 */
export class TelegramNotificationTransport implements NotificationTransport {
  readonly kind: NotificationTransportKind = 'TELEGRAM';

  constructor(
    private readonly bots: BotTokenSource,
    private readonly apiBaseUrl: string,
    private readonly timeoutMs: number,
    private readonly appearance?: TelegramOutboundAppearance,
  ) {}

  async send(
    message: OutboundMessage,
    onNetworkWait?: (timeoutMs: number) => () => void,
  ): Promise<TransportResult> {
    // The dispatcher commits its claim before calling this, on purpose, and
    // `telegramSend` asserts it — see `transaction-boundary.ts`: a send inside the
    // claim transaction could be rolled back after Telegram had already delivered.
    if (message.destination.transport !== 'TELEGRAM') {
      return {
        outcome: 'FAILED_PERMANENT',
        errorCode: 'transport.mismatch',
        errorMessage: `A Telegram transport was handed a ${message.destination.transport} destination.`,
      };
    }

    // HF-A4: a message queued before any operations group existed is addressed by the
    // dispatcher's router, never here. Retryable, so it is kept rather than failed.
    const chatId = message.destination.chatId;
    const topicId = message.destination.topicId;
    if (chatId === null) {
      return {
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'ops_group.not_connected',
        errorMessage: 'No operations log group is connected to send this to.',
      };
    }

    const scope: ScopeContext = {
      tenantId: asId<'TenantId'>(message.tenantId) as TenantId,
      botInstanceId: null,
    };

    let token: string;
    let botId: BotInstanceId;
    try {
      // The group's own bot when the message names one (WP-A4): only the bot that was
      // added to the operations group can post there.
      const named =
        message.botInstanceId === undefined
          ? undefined
          : asId<'BotInstanceId'>(message.botInstanceId);
      const bot =
        named === undefined
          ? await this.bots.activeTelegramBotForTenant(scope)
          : { id: named, token: await this.bots.tokenForBotInstance(scope, named) };
      if (bot === null || bot.token === null) {
        // No bot is configured for this tenant. Permanent: retrying cannot
        // conjure one, and the operator needs to be told rather than have the
        // queue quietly grow.
        return {
          outcome: 'FAILED_PERMANENT',
          errorCode: 'telegram.no_bot_configured',
          errorMessage: 'This tenant has no active bot instance to send from.',
          ...(message.botInstanceId !== undefined ? { chatProblem: 'BOT_INACTIVE' as const } : {}),
        };
      }
      token = bot.token;
      botId = bot.id;
    } catch (error) {
      return {
        outcome: 'FAILED_RETRYABLE',
        errorCode: 'telegram.token_unavailable',
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }

    // Built by the shared helper, so the customer-facing sender and this one cannot
    // disagree about `link_preview_options` or `parse_mode`. The template's declared
    // format decides the HTML flag, per key: UNK-TXT-002 records that the legacy
    // renderer's HTML contract is unstated and contradictory, and we do not have one
    // global answer either.
    const buttons = message.buttons;
    const decoration =
      this.appearance !== undefined
        ? await this.appearance.decorationFor(scope, botId, 'OPERATIONS')
        : NO_DECORATION;
    const marked = markOperationsIcons(message.text, decoration);
    const format = message.html ? 'TELEGRAM_HTML' : 'PLAIN_TEXT';
    const request = ({ text, entities }: DecoratedText, selected = buttons) => {
      const body = textMessageBody({
        chatId,
        text,
        entities,
        html: message.html,
        ...(selected === undefined || selected.length === 0
          ? {}
          : {
              buttons: selected.map((button) =>
                button.data !== undefined
                  ? { text: button.text, data: button.data, row: button.row }
                  : { text: button.text, url: button.url, row: button.row },
              ),
            }),
      });
      if (topicId !== null) body.message_thread_id = topicId;
      if (message.authorizePrivateSend !== undefined) body.protect_content = true;
      return { token, apiBaseUrl: this.apiBaseUrl, timeoutMs: this.timeoutMs, body };
    };
    const send = async (
      request: Parameters<typeof telegramSend>[0],
    ): Promise<TelegramSendOutcome> => {
      if (message.authorizePrivateSend !== undefined) {
        try {
          const decision = await message.authorizePrivateSend();
          if (decision === 'TENANT_INACTIVE') {
            return {
              outcome: 'FAILED_RETRYABLE',
              errorCode: 'notification.private_tenant_inactive',
              errorMessage: 'The tenant is currently inactive.',
            };
          }
          if (decision !== 'AUTHORIZED') {
            return {
              outcome: 'FAILED_PERMANENT',
              errorCode: 'notification.private_recipient_revoked',
              errorMessage: 'The private recipient is no longer authorized.',
            };
          }
        } catch {
          return {
            outcome: 'FAILED_RETRYABLE',
            errorCode: 'notification.private_recipient_unavailable',
            errorMessage: 'The private recipient could not be verified.',
          };
        }
      }
      const done = onNetworkWait?.(request.timeoutMs);
      try {
        return await telegramSend(request);
      } finally {
        done?.();
      }
    };
    let result =
      this.appearance === undefined
        ? await send(request(decorateAppearance(marked, format, NO_DECORATION)))
        : await this.appearance.send(
            'OPERATIONS',
            botId,
            marked,
            format,
            decoration,
            (body) => request(body),
            false,
            send,
          );
    /*
     * A button Telegram cannot open (BUTTON_URL_INVALID) is not a reason to lose the log
     * line: the address was a courtesy. Sent once more, plain. Only that refusal — any other
     * failure keeps its ordinary classification and the dispatcher's retry.
     */
    if (
      buttons !== undefined &&
      buttons.length > 0 &&
      result.outcome === 'FAILED_PERMANENT' &&
      /BUTTON_URL_INVALID/i.test(result.errorMessage)
    ) {
      // Only the link buttons were the courtesy: the actions (PR-2) stay.
      const actions = buttons.filter((button) => button.data !== undefined);
      result = await send(
        request(
          decorateAppearance(marked, format, NO_DECORATION),
          actions.map((button, row) => ({ ...button, row })),
        ),
      );
    }
    // The transport's own result shape carries no message id, so it is dropped here
    // rather than widened: a notification's identity is its row, and an operations
    // message nobody replies to has no use for Telegram's id.
    if (result.outcome === 'SUCCEEDED') return { outcome: 'SUCCEEDED' };
    // HF-A4: a 429 says RATE, and the dispatcher treats it as throughput rather than a
    // failure of the message. Only the 429 itself: a timeout or an unreadable answer is an
    // unknown outcome and stays an ordinary, counted retry.
    if (result.outcome === 'FAILED_RETRYABLE' && result.errorCode === 'telegram.rate_limited') {
      return { ...result, rateLimited: true };
    }
    // WP-A4: say WHY in flags, so the dispatcher never parses Telegram's sentence. A
    // missing topic is only meaningful when a topic was addressed.
    if (message.destination.topicId !== null && isMissingForumTopicError(result.errorMessage)) {
      return { ...result, topicMissing: true };
    }
    const chatProblem = chatAccessProblemOf(result.errorMessage);
    return chatProblem === null ? result : { ...result, chatProblem };
  }
}
