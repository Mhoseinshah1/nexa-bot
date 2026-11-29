import type { AppearanceBotRecord } from './ports.js';

/**
 * A successful test enables custom emoji in messages sent by this bot.
 */
export function isCustomEmojiEligible(bot: Pick<AppearanceBotRecord, 'test'> | undefined): boolean {
  return bot !== undefined && bot.test !== null && bot.test.outcome === 'SENT';
}

export function isKeyboardEmojiEligible(
  bot: Pick<AppearanceBotRecord, 'test' | 'keyboardEmojiEligible'> | undefined,
): boolean {
  // Keep the legacy behavior for bots without a separate keyboard verdict.
  return bot?.keyboardEmojiEligible ?? isCustomEmojiEligible(bot);
}
