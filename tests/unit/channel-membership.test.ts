import { describe, expect, it, vi } from 'vitest';
import {
  CHANNEL_MEMBERSHIP_RECOVERED_CODE,
  CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
  parseSettingValue,
  telegramChannelIdentity,
  telegramChannelJoinUrl,
  type TelegramChannel,
  type TenantContext,
} from '@nexa/contracts';
import {
  ChannelMembershipService,
  membershipOf,
  type ChannelMembershipAnswer,
} from '../../apps/api/src/modules/commerce/customers/application/channel-membership.service';
import { TelegramChatMemberReader } from '../../apps/api/src/modules/commerce/customers/infrastructure/telegram-chat-member.reader';

/**
 * Package B — mandatory channel membership, the rules without Telegram or a database
 * (`docs/package-b-channel-membership-audit.md`).
 */

const TENANT = { tenantId: 'tenant-a' } as TenantContext;
const OTHER_TENANT = { tenantId: 'tenant-b' } as TenantContext;
const PUBLIC: TelegramChannel = { handle: '@nexa_news', mandatory: true };
const PRIVATE: TelegramChannel = {
  chatId: '-1001234567890',
  joinUrl: 'https://t.me/+AbCdEf',
  mandatory: true,
};
const OPTIONAL: TelegramChannel = { handle: '@nexa_extra', mandatory: false };

function harness(
  channels: readonly TelegramChannel[],
  answer: (chatId: string) => ChannelMembershipAnswer,
) {
  let now = 1_000_000;
  let configured = channels;
  const read = vi.fn(async (_scope: TenantContext, input: { chatId: string }) =>
    answer(input.chatId),
  );
  const record = vi.fn(async (_scope: unknown, _event: { code: string }) => ({}) as never);
  const openConditions = vi.fn(async (_scope: unknown, _keys: readonly string[]) => [] as string[]);
  const service = new ChannelMembershipService({
    reader: { read },
    channels: async () => configured,
    opsEvents: { record },
    conditions: { openConditions },
    clock: { now: () => new Date(now) },
    logger: { warn: () => undefined, info: () => undefined, error: () => undefined } as never,
  });
  const ask = (
    options: { fresh?: boolean; bot?: string; user?: string; scope?: TenantContext } = {},
  ) =>
    service.missingRequired(options.scope ?? TENANT, {
      botInstanceId: options.bot ?? 'bot-1',
      telegramUserId: options.user ?? '910910',
      fresh: options.fresh ?? false,
    });
  return {
    service,
    read,
    record,
    openConditions,
    ask,
    advance: (ms: number) => (now += ms),
    configure: (next: readonly TelegramChannel[]) => (configured = next),
  };
}

describe('membershipOf (brief B2)', () => {
  it('reads creator, administrator and member as members', () => {
    for (const status of ['creator', 'administrator', 'member']) {
      expect(membershipOf({ status, isMember: null })).toEqual({ kind: 'MEMBER' });
    }
  });

  it('reads restricted as a member only when Telegram says is_member', () => {
    expect(membershipOf({ status: 'restricted', isMember: true })).toEqual({ kind: 'MEMBER' });
    expect(membershipOf({ status: 'restricted', isMember: false })).toEqual({
      kind: 'NOT_MEMBER',
    });
    expect(membershipOf({ status: 'restricted', isMember: null })).toEqual({
      kind: 'UNKNOWN',
      code: 'telegram.chat_member_status',
    });
  });

  it('reads left and kicked as not a member, and an undocumented status as unknown', () => {
    expect(membershipOf({ status: 'left', isMember: null })).toEqual({ kind: 'NOT_MEMBER' });
    expect(membershipOf({ status: 'kicked', isMember: null })).toEqual({ kind: 'NOT_MEMBER' });
    expect(membershipOf({ status: 'banned_forever', isMember: null }).kind).toBe('UNKNOWN');
  });
});

describe('the telegram.channels setting (audit §2.1)', () => {
  const parse = (value: unknown) => parseSettingValue('telegram.channels', value);

  it('still accepts every value stored before Package B', () => {
    expect(parse([{ handle: '@legacy_channel', mandatory: true }]).ok).toBe(true);
  });

  it('accepts a private channel by id and invite link', () => {
    expect(parse([PRIVATE]).ok).toBe(true);
  });

  it('refuses a channel with nothing to ask Telegram about', () => {
    expect(parse([{ joinUrl: 'https://t.me/+AbCdEf', mandatory: false }]).ok).toBe(false);
  });

  it('refuses a required channel a customer could not open', () => {
    expect(parse([{ chatId: '-1001234567890', mandatory: true }]).ok).toBe(false);
    // Optional is allowed: nobody is told to join it.
    expect(parse([{ chatId: '-1001234567890', mandatory: false }]).ok).toBe(true);
  });

  it('refuses a join link that is not Telegram, and two channels with one id', () => {
    expect(
      parse([{ chatId: '-1001234567890', joinUrl: 'https://evil.example/join', mandatory: true }])
        .ok,
    ).toBe(false);
    expect(parse([PRIVATE, { ...PRIVATE, joinUrl: 'https://t.me/+Other' }]).ok).toBe(false);
    expect(parse([PUBLIC, { handle: '@NEXA_NEWS', mandatory: false }]).ok).toBe(false);
  });

  it('opens the join link when there is one, else the public handle', () => {
    expect(telegramChannelJoinUrl(PUBLIC)).toBe('https://t.me/nexa_news');
    expect(telegramChannelJoinUrl(PRIVATE)).toBe('https://t.me/+AbCdEf');
  });

  it('asks about a channel by its chat id whenever it has one, even beside a handle', () => {
    // A handle can be renamed or given away; the numeric id is the channel (audit §2.1).
    expect(telegramChannelIdentity({ ...PUBLIC, chatId: '-1009876543210' })).toBe('-1009876543210');
    expect(telegramChannelIdentity(PUBLIC)).toBe('@nexa_news');
    expect(telegramChannelIdentity(PRIVATE)).toBe('-1001234567890');
  });
});

describe('ChannelMembershipService (brief B1, B5, B6)', () => {
  it('passes a customer who is in every required channel', async () => {
    const { ask } = harness([PUBLIC, PRIVATE], () => ({ kind: 'MEMBER' }));
    expect(await ask()).toEqual([]);
  });

  it('names exactly the required channel that is missing, and never asks about an optional one', async () => {
    const { ask, read } = harness([PUBLIC, OPTIONAL, PRIVATE], (chatId) =>
      chatId === PRIVATE.chatId ? { kind: 'NOT_MEMBER' } : { kind: 'MEMBER' },
    );
    expect(await ask()).toEqual([PRIVATE]);
    expect(read.mock.calls.map(([, input]) => input.chatId)).toEqual([
      '@nexa_news',
      PRIVATE.chatId,
    ]);
  });

  it('isolates an unresolved individual from outage and recovery, preserving other requirements', async () => {
    const { ask, record, openConditions } = harness([PUBLIC, PRIVATE], (chatId) =>
      chatId === PRIVATE.chatId
        ? { kind: 'NOT_MEMBER' }
        : {
            kind: 'UNKNOWN',
            code: 'telegram.rejected.400',
            cause: 'CUSTOMER_UNRESOLVED',
          },
    );
    expect(await ask()).toEqual([PRIVATE]);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      TENANT,
      expect.objectContaining({
        code: 'channels.membership_customer_unresolved',
        severity: 'INFO',
      }),
    );
    expect(openConditions).not.toHaveBeenCalled();
    expect(JSON.stringify(record.mock.calls)).not.toContain('910910');
  });

  it('asks about a private channel by its numeric id', async () => {
    const { ask, read } = harness([PRIVATE], () => ({ kind: 'MEMBER' }));
    await ask();
    expect(read.mock.calls[0]?.[1].chatId).toBe('-1001234567890');
  });

  it('fails open on a check Telegram could not answer, and records the condition once a minute', async () => {
    const { ask, record, advance } = harness([PUBLIC], () => ({
      kind: 'UNKNOWN',
      code: 'telegram.rejected.403',
    }));
    expect(await ask()).toEqual([]);
    advance(11_000);
    expect(await ask()).toEqual([]);
    const outages = record.mock.calls.filter(
      ([, event]) => event.code === CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
    );
    expect(outages).toHaveLength(1);
    expect(outages[0]?.[1]).toMatchObject({
      severity: 'WARN',
      dedupeKey: `${CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE}:bot-1`,
      context: {
        botInstanceId: 'bot-1',
        channels: ['@nexa_news'],
        reasons: ['telegram.rejected.403'],
      },
    });
    advance(60_000);
    await ask();
    expect(
      record.mock.calls.filter(([, event]) => event.code === CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE),
    ).toHaveLength(2);
  });

  it('treats a reader that throws as unknown, never as not a member', async () => {
    const { service } = harness([PUBLIC], () => {
      throw new Error('network');
    });
    expect(
      await service.missingRequired(TENANT, {
        botInstanceId: 'bot-1',
        telegramUserId: '1',
        fresh: false,
      }),
    ).toEqual([]);
  });

  it('recovers the condition on the next answer Telegram gives', async () => {
    let failing = true;
    const { ask, record, advance } = harness([PUBLIC], () =>
      failing ? { kind: 'UNKNOWN', code: 'telegram.server_error.502' } : { kind: 'MEMBER' },
    );
    await ask();
    failing = false;
    advance(11_000);
    await ask();
    expect(record.mock.calls.map(([, event]) => event.code)).toEqual([
      CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      CHANNEL_MEMBERSHIP_RECOVERED_CODE,
    ]);
    expect(record.mock.calls[1]?.[1]).toMatchObject({
      recoversCode: CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      recoversDedupeKey: `${CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE}:bot-1`,
    });
  });

  it('recovers an outage another process recorded, looking at most once a minute', async () => {
    const { ask, record, openConditions, advance } = harness([PUBLIC], () => ({ kind: 'MEMBER' }));
    openConditions.mockResolvedValue([CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE]);
    await ask({ user: '1' });
    await ask({ user: '2' });
    expect(openConditions).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[1]).toMatchObject({ code: CHANNEL_MEMBERSHIP_RECOVERED_CODE });
    advance(61_000);
    await ask({ user: '3' });
    expect(openConditions).toHaveBeenCalledTimes(2);
  });

  it('writes a flapping channel’s outage at most once a minute (Codex review of #86)', async () => {
    let failing = true;
    const { ask, record, advance } = harness([PUBLIC], () =>
      failing ? { kind: 'UNKNOWN', code: 'telegram.server_error.502' } : { kind: 'MEMBER' },
    );
    // Unknown, answered, unknown, answered … every eleven seconds, past each cache window.
    for (let flap = 0; flap < 4; flap += 1) {
      await ask({ user: String(flap), fresh: true });
      failing = !failing;
      advance(11_000);
    }
    const outages = record.mock.calls.filter(
      ([, event]) => event.code === CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
    );
    expect(outages).toHaveLength(1);
  });

  it('recovers the outage once the operator corrects the channel’s id (Codex review of #86)', async () => {
    const WRONG: TelegramChannel = {
      chatId: '-1000000000001',
      joinUrl: 'https://t.me/+x',
      mandatory: true,
    };
    const RIGHT: TelegramChannel = {
      chatId: '-1000000000002',
      joinUrl: 'https://t.me/+x',
      mandatory: true,
    };
    const { ask, record, configure, advance } = harness([WRONG], (chatId) =>
      chatId === WRONG.chatId
        ? { kind: 'UNKNOWN', code: 'telegram.rejected.400' }
        : { kind: 'MEMBER' },
    );
    await ask();
    configure([RIGHT]);
    advance(1_000);
    await ask();
    expect(record.mock.calls.map(([, event]) => event.code)).toEqual([
      CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      CHANNEL_MEMBERSHIP_RECOVERED_CODE,
    ]);
    // The recovery resolves the very row the outage opened, though no channel is shared.
    const [outage, recovery] = record.mock.calls.map(([, event]) => event) as unknown as {
      dedupeKey: string;
      recoversDedupeKey?: string;
    }[];
    expect(recovery?.recoversDedupeKey).toBe(outage?.dedupeKey);
  });

  it('keeps an administrator-permission outage open when an earlier cached member is checked', async () => {
    let failing = false;
    const { ask, read, record, advance } = harness([PUBLIC], () =>
      failing ? { kind: 'UNKNOWN', code: 'telegram.rejected.403' } : { kind: 'MEMBER' },
    );
    await ask({ user: '1' });
    failing = true;
    expect(await ask({ user: '2' })).toEqual([]);
    expect(await ask({ user: '1' })).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(record.mock.calls.map(([, event]) => event.code)).toEqual([
      CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
    ]);
    failing = false;
    advance(1);
    await ask({ user: '3' });
    expect(record.mock.calls[1]?.[1].code).toBe(CHANNEL_MEMBERSHIP_RECOVERED_CODE);
  });

  it('resolves an outage when the last required channel is removed without another Telegram read', async () => {
    const { ask, configure, read, record, advance } = harness([PUBLIC], () => ({
      kind: 'UNKNOWN',
      code: 'telegram.rejected.403',
    }));
    await ask();
    configure([OPTIONAL]);
    advance(1);
    expect(await ask()).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(record.mock.calls.map(([, event]) => event.code)).toEqual([
      CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      CHANNEL_MEMBERSHIP_RECOVERED_CODE,
    ]);
  });

  it('keeps a newer outage open when an earlier shared read finishes successfully', async () => {
    const { ask, read, record, advance } = harness([PUBLIC], () => ({ kind: 'MEMBER' }));
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    let answerRead!: (answer: ChannelMembershipAnswer) => void;
    const oldAnswer = new Promise<ChannelMembershipAnswer>((resolve) => {
      answerRead = resolve;
    });
    read.mockImplementationOnce(async () => {
      markReadStarted();
      return oldAnswer;
    });
    read.mockResolvedValueOnce({ kind: 'UNKNOWN', code: 'telegram.rejected.403' });

    const first = ask({ user: '1' });
    await readStarted;
    advance(1);
    expect(await ask({ user: '2' })).toEqual([]);
    advance(1);
    const shared = ask({ user: '1', fresh: true });
    answerRead({ kind: 'MEMBER' });
    expect(await Promise.all([first, shared])).toEqual([[], []]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(record.mock.calls.map(([, event]) => event.code)).toEqual([
      CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
    ]);

    await ask({ user: '3' });
    expect(record.mock.calls[1]?.[1]).toMatchObject({
      code: CHANNEL_MEMBERSHIP_RECOVERED_CODE,
      recoversBefore: new Date(1_000_002),
    });
  });

  it('shares one Telegram read among concurrent turns for the same key (Codex review of #86)', async () => {
    const { ask, read } = harness([PUBLIC, PRIVATE], () => ({ kind: 'MEMBER' }));
    await Promise.all([ask(), ask(), ask({ fresh: true }), ask()]);
    expect(read).toHaveBeenCalledTimes(2);
    // Another customer is another key.
    await ask({ user: 'someone-else' });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('keeps a member about a minute, and a non-member only ten seconds', async () => {
    let member = true;
    const { ask, read, advance } = harness([PUBLIC], () =>
      member ? { kind: 'MEMBER' } : { kind: 'NOT_MEMBER' },
    );
    await ask();
    member = false;
    advance(59_000);
    expect(await ask()).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    advance(2_000);
    expect(await ask()).toEqual([PUBLIC]);
    expect(read).toHaveBeenCalledTimes(2);
    member = true;
    advance(9_000);
    expect(await ask()).toEqual([PUBLIC]);
    expect(read).toHaveBeenCalledTimes(2);
    advance(2_000);
    expect(await ask()).toEqual([]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not erase or extend a recent negative on a customer-specific lookup refusal', async () => {
    let first = true;
    const { ask, advance } = harness([PUBLIC], () =>
      first
        ? { kind: 'NOT_MEMBER' }
        : { kind: 'UNKNOWN', code: 'telegram.rejected.400', cause: 'CUSTOMER_UNRESOLVED' },
    );
    expect(await ask()).toEqual([PUBLIC]);
    first = false;
    advance(9000);
    expect(await ask({ fresh: true })).toEqual([PUBLIC]);
    advance(1100);
    expect(await ask()).toEqual([]);
  });

  it('asks again for the check button, but keeps a cached member', async () => {
    let member = false;
    const { ask, read } = harness([PUBLIC], () =>
      member ? { kind: 'MEMBER' } : { kind: 'NOT_MEMBER' },
    );
    expect(await ask()).toEqual([PUBLIC]);
    member = true;
    expect(await ask()).toEqual([PUBLIC]);
    expect(await ask({ fresh: true })).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(await ask({ fresh: true })).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('never serves one bot’s, tenant’s or customer’s answer to another', async () => {
    const { ask, read } = harness([PUBLIC], () => ({ kind: 'MEMBER' }));
    await ask();
    await ask({ bot: 'bot-2' });
    await ask({ scope: OTHER_TENANT });
    await ask({ user: '920920' });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('asks nothing when no channel is required', async () => {
    const { ask, read } = harness([OPTIONAL], () => ({ kind: 'NOT_MEMBER' }));
    expect(await ask()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('TelegramChatMemberReader (audit §2.2)', () => {
  const reader = (outcome: unknown, token: string | null = 'the-token') => {
    const call = vi.fn(async () => outcome as never);
    return {
      call,
      reader: new TelegramChatMemberReader({
        bots: { tokenForBotInstance: async () => token },
        apiBaseUrl: 'http://telegram.invalid',
        timeoutMs: 1_000,
        call,
      }),
    };
  };
  const input = { botInstanceId: 'bot-1', chatId: '@nexa_news', telegramUserId: '910910' };

  it('retries one reset on a read within the original budget and respects a per-bot 429', async () => {
    const { reader: r, call } = reader({
      outcome: 'SUCCEEDED',
      member: { status: 'left', isMember: null },
    });
    call.mockResolvedValueOnce({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.unreachable',
      errorMessage: 'x',
      transportObservation: {
        networkCodes: ['ECONNRESET'],
        aborted: false,
        stage: 'BEFORE_RESPONSE_HEADERS',
      },
    } as never);
    expect(await r.read(TENANT, input)).toEqual({ kind: 'NOT_MEMBER' });
    expect(call).toHaveBeenCalledTimes(2);
    call.mockResolvedValueOnce({
      outcome: 'FAILED_RETRYABLE',
      errorCode: 'telegram.rate_limited',
      errorMessage: 'x',
      retryAfterMs: 60000,
    } as never);
    await r.read(TENANT, input);
    expect(await r.read(TENANT, { ...input, telegramUserId: '888' })).toMatchObject({
      code: 'telegram.rate_limited',
    });
    expect(call).toHaveBeenCalledTimes(3);
    expect(await r.read(TENANT, { ...input, botInstanceId: 'another' })).toEqual({
      kind: 'NOT_MEMBER',
    });
  });

  it('maps a ChatMember through membershipOf, with the receiving bot’s token', async () => {
    const { reader: r, call } = reader({
      outcome: 'SUCCEEDED',
      member: { status: 'left', isMember: null },
    });
    expect(await r.read(TENANT, input)).toEqual({ kind: 'NOT_MEMBER' });
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'the-token', chatId: '@nexa_news', userId: '910910' }),
    );
  });

  it('reads every failed call as unknown, carrying Telegram’s code', async () => {
    for (const errorCode of [
      'telegram.rejected.403',
      'telegram.rejected.400',
      'telegram.unreachable',
    ]) {
      const { reader: r } = reader({
        outcome: errorCode === 'telegram.unreachable' ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT',
        errorCode,
        errorMessage: 'x',
      });
      expect(await r.read(TENANT, input)).toEqual({
        kind: 'UNKNOWN',
        code: errorCode,
        cause: expect.any(String),
      });
    }
  });

  it('OPS-04: tells a refusal’s causes apart by Telegram’s words, and keeps none of them', async () => {
    const cases: readonly [string, string, string][] = [
      ['telegram.rejected.400', 'Bad Request: chat not found', 'CHAT_NOT_FOUND'],
      ['telegram.rejected.400', 'Bad Request: member list is inaccessible', 'BOT_NOT_ADMIN'],
      ['telegram.rejected.400', 'Bad Request: CHAT_ADMIN_REQUIRED', 'BOT_NOT_ADMIN'],
      ['telegram.rejected.400', 'Bad Request: PARTICIPANT_ID_INVALID', 'CUSTOMER_UNRESOLVED'],
      ['telegram.rejected.400', 'Bad Request: user not found', 'CUSTOMER_UNRESOLVED'],
      ['telegram.rejected.400', 'Bad Request: something new', 'OTHER'],
      [
        'telegram.rejected.403',
        'Forbidden: bot is not a member of the channel chat',
        'BOT_NOT_ADMIN',
      ],
      ['telegram.rejected.401', 'Unauthorized', 'BOT_TOKEN'],
      ['telegram.rate_limited', 'Too Many Requests', 'TELEGRAM_UNAVAILABLE'],
      ['telegram.server_error.502', 'Bad Gateway', 'TELEGRAM_UNAVAILABLE'],
      ['telegram.unreachable', 'aborted', 'TELEGRAM_UNAVAILABLE'],
    ];
    for (const [errorCode, errorMessage, cause] of cases) {
      const reader = new TelegramChatMemberReader({
        bots: { tokenForBotInstance: async () => 'synthetic' },
        apiBaseUrl: 'http://telegram.invalid',
        timeoutMs: 1,
        call: async () =>
          ({
            outcome: /rejected/.test(errorCode) ? 'FAILED_PERMANENT' : 'FAILED_RETRYABLE',
            errorCode,
            errorMessage,
          }) as never,
      });
      const answer = await reader.read({ tenantId: 't1', botInstanceId: null } as never, {
        botInstanceId: 'b1',
        chatId: '@required',
        telegramUserId: '7',
      });
      // Never a verdict about the customer, whatever the cause: the owner's policy (B5).
      expect(answer).toEqual({ kind: 'UNKNOWN', code: errorCode, cause });
    }
  });

  it('is unknown without a usable bot token, and asks Telegram nothing', async () => {
    const { reader: r, call } = reader({ outcome: 'SUCCEEDED' }, null);
    expect((await r.read(TENANT, input)).kind).toBe('UNKNOWN');
    expect(call).not.toHaveBeenCalled();
  });
});
