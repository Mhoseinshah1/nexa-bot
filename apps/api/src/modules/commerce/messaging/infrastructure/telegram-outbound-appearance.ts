import {
  type BotInstanceId,
  type Logger,
  type TemplateFormat,
  type TenantContext,
} from '@nexa/contracts';
import type {
  TelegramRequest,
  TelegramSendOutcome,
} from '../../../../infrastructure/telegram/send-message.js';
import { telegramSend } from '../../../../infrastructure/telegram/send-message.js';
import {
  decorateAppearance,
  leadingAppearance,
  NO_DECORATION,
  type AppearanceDecoration,
  type DecoratedText,
} from '../application/appearance-render.js';
import type { AppearanceReader } from '../application/ports.js';

type Surface = 'OPERATIONS' | 'BROADCAST' | 'BACKUP';

/** Shares the exact per-bot eligibility check used by the customer messenger. */
export class TelegramOutboundAppearance {
  constructor(
    private readonly appearance: Pick<AppearanceReader, 'decorationFor'>,
    private readonly logger: Pick<Logger, 'debug' | 'warn'>,
  ) {}

  async decorationFor(
    scope: TenantContext,
    botId: BotInstanceId,
    surface: Surface,
  ): Promise<AppearanceDecoration> {
    try {
      return await this.appearance.decorationFor(scope, botId);
    } catch {
      this.logger.warn(
        { surface, botId, outcome: 'CONFIGURATION_UNREADABLE' },
        'Telegram appearance',
      );
      return NO_DECORATION;
    }
  }

  async send(
    surface: Surface,
    botId: BotInstanceId | undefined,
    text: string,
    format: TemplateFormat,
    decoration: AppearanceDecoration,
    request: (text: DecoratedText, useCustomEmoji: boolean) => TelegramRequest,
    hasButtonIcons = false,
  ): Promise<TelegramSendOutcome> {
    const decorated = decorateAppearance(text, format, decoration);
    const first = await telegramSend(request(decorated, true));
    if (
      (decorated.decorated === 0 && !hasButtonIcons) ||
      first.outcome !== 'FAILED_PERMANENT' ||
      first.errorCode !== 'telegram.rejected.400' ||
      (!/custom.?emoji|CUSTOM_EMOJI|entit(?:y|ies)/iu.test(first.errorMessage) &&
        !(hasButtonIcons && /BUTTON_TYPE_INVALID/iu.test(first.errorMessage)))
    )
      return first;

    const result = await telegramSend(
      request(decorateAppearance(text, format, NO_DECORATION), false),
    );
    // A refusal can concern one custom ID. Preserve the bot's other working configuration.
    this.logger.warn(
      {
        surface,
        botId,
        outcome: result.outcome === 'SUCCEEDED' ? 'PLAIN_FALLBACK_SENT' : 'PLAIN_FALLBACK_FAILED',
        decoratedSlots: decorated.decorated,
      },
      'Telegram refused an appearance decoration',
    );
    return result;
  }
}

/**
 * Existing operations templates often begin a line with the Unicode fallback. Turn only a
 * configured, identical leading glyph into a marker, so customization replaces the glyph
 * without changing the wording, number of icons, or ordinary rendering.
 */
export function markOperationsIcons(text: string, decoration: AppearanceDecoration): string {
  return text
    .split('\n')
    .map((line) => {
      const leading = leadingAppearance(line, decoration);
      return leading === null ? line : `{icon:${leading.slot}} ${leading.remaining}`;
    })
    .join('\n');
}
