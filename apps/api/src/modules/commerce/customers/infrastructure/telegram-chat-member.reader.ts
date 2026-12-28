import type { BotInstanceId, ScopeContext, TenantContext } from '@nexa/contracts';
import { telegramGetChatMember } from '../../../../infrastructure/telegram/send-message.js';
import {
  membershipFailureCauseOf,
  membershipOf,
  type ChannelMembershipAnswer,
  type ChatMemberReader,
  type MembershipFailureCause,
} from '../application/channel-membership.service.js';

/**
 * OPS-04: a 400 is one code for unrelated faults, told apart only by Telegram's own words. The
 * words choose a closed cause and go no further: they are never logged or stored.
 */
function causeOf(code: string, description: string): MembershipFailureCause {
  if (code === 'telegram.rejected.400') {
    if (/chat not found|CHANNEL_INVALID|USERNAME_(?:NOT_OCCUPIED|INVALID)/iu.test(description)) {
      return 'CHAT_NOT_FOUND';
    }
    if (/member list is inaccessible|CHAT_ADMIN_REQUIRED|CHANNEL_PRIVATE/iu.test(description)) {
      return 'BOT_NOT_ADMIN';
    }
    if (
      /user not found|member not found|PARTICIPANT_ID_INVALID|USER_ID_INVALID/iu.test(description)
    ) {
      return 'CUSTOMER_UNRESOLVED';
    }
  }
  return membershipFailureCauseOf(code);
}

/** The one thing this adapter needs from the bot rows: the token of an ACTIVE bot. */
export interface BotTokenSource {
  tokenForBotInstance(scope: ScopeContext, botInstanceId: BotInstanceId): Promise<string | null>;
}

/**
 * `getChatMember` through the RECEIVING bot's own token (Package B, audit §2.2).
 *
 * Every failure is UNKNOWN, carrying Telegram's error code for the operator: a bot that is
 * not an administrator of the channel (403), a chat that does not exist (400), a timeout, a
 * 5xx or a 429. None of them is Telegram saying the customer left, so none of them may stop
 * a customer. The token never leaves this function and is never logged.
 */
export class TelegramChatMemberReader implements ChatMemberReader {
  // Telegram throttles the receiving bot. A second customer cannot reset this wait.
  private readonly holds = new Map<string, number>();

  constructor(
    private readonly deps: {
      readonly bots: BotTokenSource;
      readonly apiBaseUrl: string;
      readonly timeoutMs: number;
      readonly call?: typeof telegramGetChatMember;
    },
  ) {}

  async read(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly chatId: string;
      readonly telegramUserId: string;
    },
  ): Promise<ChannelMembershipAnswer> {
    const key = `${scope.tenantId}:${input.botInstanceId}`;
    const held = (): ChannelMembershipAnswer | null => {
      const remaining = (this.holds.get(key) ?? 0) - performance.now();
      if (remaining > 0)
        return {
          kind: 'UNKNOWN',
          code: 'telegram.rate_limited',
          cause: 'TELEGRAM_UNAVAILABLE',
          observation: { retryAfterMs: Math.ceil(remaining) },
        };
      this.holds.delete(key);
      return null;
    };
    const pause = held();
    if (pause) return pause;
    const token = await this.deps.bots.tokenForBotInstance(
      scope,
      input.botInstanceId as BotInstanceId,
    );
    if (token === null) return { kind: 'UNKNOWN', code: 'nexa.bot_token_unavailable' };
    const call = this.deps.call ?? telegramGetChatMember;
    const request = {
      token,
      apiBaseUrl: this.deps.apiBaseUrl,
      timeoutMs: this.deps.timeoutMs,
      chatId: input.chatId,
      userId: input.telegramUserId,
    };
    const deadline = performance.now() + request.timeoutMs;
    let outcome = await call(request);
    // getChatMember is a read. Retry a dropped connection once inside the original
    // budget. The mutating Telegram methods never enter this path.
    if (
      outcome.outcome === 'FAILED_RETRYABLE' &&
      outcome.errorCode === 'telegram.unreachable' &&
      outcome.transportObservation?.aborted === false &&
      outcome.transportObservation.networkCodes.some((code) =>
        ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code),
      ) &&
      deadline - performance.now() >= 350
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50 + Math.floor(Math.random() * 100)));
      const remaining = Math.floor(deadline - performance.now());
      if (remaining >= 200 && !held()) outcome = await call({ ...request, timeoutMs: remaining });
    }
    if (
      outcome.outcome === 'FAILED_RETRYABLE' &&
      outcome.errorCode === 'telegram.rate_limited' &&
      outcome.retryAfterMs
    ) {
      const now = performance.now();
      for (const [bot, until] of this.holds) if (until <= now) this.holds.delete(bot);
      this.holds.set(key, Math.max(this.holds.get(key) ?? 0, now + outcome.retryAfterMs));
      return held() ?? { kind: 'UNKNOWN', code: outcome.errorCode };
    }
    if (outcome.outcome !== 'SUCCEEDED') {
      const observation =
        outcome.outcome === 'FAILED_RETRYABLE' ? outcome.transportObservation : undefined;
      return {
        kind: 'UNKNOWN',
        code: outcome.errorCode,
        cause: causeOf(outcome.errorCode, outcome.errorMessage),
        ...(observation === undefined ? {} : { observation: { ...observation } }),
      };
    }
    return membershipOf(outcome.member);
  }
}
