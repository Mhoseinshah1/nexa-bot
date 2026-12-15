import {
  telegramChannelIdentity,
  type BotChannelCheck,
  type TelegramChannel,
} from '@nexa/contracts';
import { telegramGetChatMember } from './send-message.js';

const CHANNEL_ACCESS_CODES: ReadonlySet<string> = new Set([
  'telegram.rejected.400',
  'telegram.rejected.401',
  'telegram.rejected.403',
  'telegram.rejected.404',
]);

/** Checks the bot's own membership. It does not check or change any customer's access. */
export async function checkTelegramChannelReadiness(
  input: {
    readonly token: string;
    readonly botTelegramId: string;
    readonly apiBaseUrl: string;
    readonly timeoutMs: number;
  },
  channels: readonly TelegramChannel[],
  readMember = telegramGetChatMember,
): Promise<readonly BotChannelCheck[]> {
  const results: BotChannelCheck[] = [];
  let rateLimited = false;
  for (const configured of channels) {
    if (!configured.mandatory) continue;
    const channel = telegramChannelIdentity(configured);
    if (rateLimited) {
      results.push({ channel, outcome: 'DEFERRED' });
      continue;
    }
    const result = await readMember({
      token: input.token,
      apiBaseUrl: input.apiBaseUrl,
      timeoutMs: input.timeoutMs,
      chatId: channel,
      userId: input.botTelegramId,
    });
    let outcome: BotChannelCheck['outcome'] = 'UNAVAILABLE';
    if (result.outcome === 'SUCCEEDED') {
      const status = result.member.status;
      if (status === 'administrator' || status === 'creator') outcome = 'ADMINISTRATOR';
      else if (['member', 'restricted', 'left', 'kicked'].includes(status)) {
        outcome = 'NOT_ADMINISTRATOR';
      }
    } else if (result.errorCode === 'telegram.rate_limited') {
      rateLimited = true;
      outcome = 'RATE_LIMITED';
    } else if (CHANNEL_ACCESS_CODES.has(result.errorCode)) {
      outcome = 'ACCESS_OR_CONFIGURATION';
    }
    results.push({ channel, outcome });
  }
  return results;
}
