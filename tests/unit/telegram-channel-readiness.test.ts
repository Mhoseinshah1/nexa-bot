import { describe, expect, it, vi } from 'vitest';
import { checkTelegramChannelReadiness } from '../../apps/api/src/infrastructure/telegram/channel-readiness.js';
import type { TelegramChatMemberOutcome } from '../../apps/api/src/infrastructure/telegram/send-message.js';

const input = {
  token: 'test-token',
  botTelegramId: '37',
  apiBaseUrl: 'https://telegram.invalid',
  timeoutMs: 200,
};

const member = (status: string): TelegramChatMemberOutcome => ({
  outcome: 'SUCCEEDED',
  member: { status, isMember: null, canManageTopics: null, canSendMessages: null },
});

describe('mandatory channel readiness', () => {
  it('reads the bot itself and requires a role Telegram identifies as administrative', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(member('administrator'))
      .mockResolvedValueOnce(member('member'))
      .mockResolvedValueOnce(member('future_role'));
    const result = await checkTelegramChannelReadiness(
      input,
      [
        { chatId: '-10011111', mandatory: true },
        { handle: '@optional_channel', mandatory: false },
        { handle: '@member_channel', mandatory: true },
        { handle: '@changed_channel', mandatory: true },
      ],
      read,
    );
    expect(result).toEqual([
      { channel: '-10011111', outcome: 'ADMINISTRATOR' },
      { channel: '@member_channel', outcome: 'NOT_ADMINISTRATOR' },
      { channel: '@changed_channel', outcome: 'UNAVAILABLE' },
    ]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenNthCalledWith(1, {
      token: input.token,
      apiBaseUrl: input.apiBaseUrl,
      timeoutMs: input.timeoutMs,
      chatId: '-10011111',
      userId: input.botTelegramId,
    });
  });

  it('separates a permission or configuration refusal from an unavailable read and stops on 429', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ outcome: 'FAILED_PERMANENT', errorCode: 'telegram.rejected.403' })
      .mockResolvedValueOnce({ outcome: 'FAILED_RETRYABLE', errorCode: 'telegram.unreachable' })
      .mockResolvedValueOnce({ outcome: 'FAILED_RETRYABLE', errorCode: 'telegram.rate_limited' });
    const result = await checkTelegramChannelReadiness(
      input,
      [
        { handle: '@first_channel', mandatory: true },
        { handle: '@second_channel', mandatory: true },
        { handle: '@third_channel', mandatory: true },
        { handle: '@last_channel', mandatory: true },
      ],
      read,
    );
    expect(result).toEqual([
      { channel: '@first_channel', outcome: 'ACCESS_OR_CONFIGURATION' },
      { channel: '@second_channel', outcome: 'UNAVAILABLE' },
      { channel: '@third_channel', outcome: 'RATE_LIMITED' },
      { channel: '@last_channel', outcome: 'DEFERRED' },
    ]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(result)).not.toContain(input.token);
  });
});
