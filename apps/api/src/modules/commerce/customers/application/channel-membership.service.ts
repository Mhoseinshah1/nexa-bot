import {
  CHANNEL_MEMBER_CACHE_MS,
  CHANNEL_MEMBERSHIP_CACHE_MAX,
  CHANNEL_MEMBERSHIP_RECORD_INTERVAL_MS,
  CHANNEL_MEMBERSHIP_RECOVERED_CODE,
  CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
  CHANNEL_NOT_MEMBER_CACHE_MS,
  CHANNEL_UNKNOWN_CACHE_MS,
  opsAggregationKey,
  telegramChannelIdentity,
  type Clock,
  type Logger,
  type OperationalEventRecorder,
  type TelegramChannel,
  type TenantContext,
} from '@nexa/contracts';
import { databaseFailureKind } from '../../../../infrastructure/logging/database-failure.js';
import { diagnosticError } from '../../../../infrastructure/redaction.js';
import type { OpenConditionReader } from './anti-spam.service.js';

/**
 * Mandatory channel membership (Package B, `docs/package-b-channel-membership-audit.md`).
 *
 * One question — which REQUIRED channels is this customer deterministically not in — asked
 * of Telegram through the receiving bot, cached briefly, and failing OPEN: a check that
 * could not be answered never stops a customer, and says so in the operations log.
 */

/** What one membership question came to. */
export type ChannelMembershipAnswer =
  | { readonly kind: 'MEMBER' }
  | { readonly kind: 'NOT_MEMBER' }
  /** Telegram could not say. `code` is its error code, for the operator; never a verdict. */
  | {
      readonly kind: 'UNKNOWN';
      readonly code: string;
      /** OPS-04: what Telegram's refusal means for the operator, when it can be told apart. */
      readonly cause?: MembershipFailureCause;
      readonly observation?: Readonly<Record<string, unknown>>;
    };

/**
 * OPS-04: why a membership question had no answer, as something an operator can act on. Never
 * a verdict about the customer: every one of these still fails open (B5).
 */
export const MEMBERSHIP_FAILURE_CAUSES = [
  /** The bot is not in the channel, was removed, or may not read its members. */
  'BOT_NOT_ADMIN',
  /** No such chat: a wrong id or handle, or a handle that changed. */
  'CHAT_NOT_FOUND',
  /** The bot's own token is missing or was refused. */
  'BOT_TOKEN',
  /** Telegram could not resolve this one customer; the channel itself may be fine. */
  'CUSTOMER_UNRESOLVED',
  /** Timeout, network, 5xx, 429: nothing is wrong with the configuration. */
  'TELEGRAM_UNAVAILABLE',
  'OTHER',
] as const;
export type MembershipFailureCause = (typeof MEMBERSHIP_FAILURE_CAUSES)[number];

/** The cause an error code alone proves; a refusal's own words refine it in the reader. */
export function membershipFailureCauseOf(code: string): MembershipFailureCause {
  if (code === 'nexa.bot_token_unavailable' || code === 'telegram.rejected.401') return 'BOT_TOKEN';
  // 404 is Telegram's answer to a token it does not know, never to an unknown chat.
  if (code === 'telegram.rejected.404') return 'BOT_TOKEN';
  if (code === 'telegram.rejected.403') return 'BOT_NOT_ADMIN';
  return membershipFailureCategory(code) === 'TRANSIENT' ? 'TELEGRAM_UNAVAILABLE' : 'OTHER';
}

/** The operator's next step per cause. The first cause in the list that is present leads. */
const REMEDY: Readonly<Record<MembershipFailureCause, string>> = {
  BOT_NOT_ADMIN: 'Make the bot an administrator of the channel.',
  CHAT_NOT_FOUND: 'Check the channel id or handle: Telegram knows no such chat.',
  BOT_TOKEN: 'Check the bot token: Telegram did not accept it, or none is stored.',
  CUSTOMER_UNRESOLVED:
    'Telegram could not resolve one customer. If other customers are checked, nothing needs changing.',
  TELEGRAM_UNAVAILABLE:
    'Telegram did not answer in time. Nothing in the channel settings needs changing; ' +
    'if it lasts, check the server connection to Telegram.',
  OTHER: 'Check that the bot is an administrator of the channel, and its id or handle.',
};

/** Groups an unavailable read for triage without drawing an access verdict. */
function membershipFailureCategory(
  code: string,
): 'ACCESS_OR_CONFIGURATION' | 'TRANSIENT' | 'UNCLASSIFIED' {
  if (
    code === 'nexa.bot_token_unavailable' ||
    code === 'telegram.rejected.400' ||
    code === 'telegram.rejected.401' ||
    code === 'telegram.rejected.403' ||
    code === 'telegram.rejected.404'
  ) {
    return 'ACCESS_OR_CONFIGURATION';
  }
  if (
    code === 'telegram.unreachable' ||
    code === 'telegram.rate_limited' ||
    code === 'telegram.unreadable_response' ||
    /^telegram\.server_error\.5[0-9]{2}$/.test(code)
  ) {
    return 'TRANSIENT';
  }
  return 'UNCLASSIFIED';
}

/**
 * Telegram's `ChatMember.status` as a membership answer (audit §2.2, brief B2).
 *
 * `restricted` is a member only when Telegram says so explicitly (`is_member: true`); a
 * status Telegram has not documented is UNKNOWN, never a guess in either direction.
 */
export function membershipOf(member: {
  readonly status: string;
  readonly isMember: boolean | null;
}): ChannelMembershipAnswer {
  switch (member.status) {
    case 'creator':
    case 'administrator':
    case 'member':
      return { kind: 'MEMBER' };
    case 'restricted':
      return member.isMember === null
        ? { kind: 'UNKNOWN', code: 'telegram.chat_member_status' }
        : { kind: member.isMember ? 'MEMBER' : 'NOT_MEMBER' };
    case 'left':
    case 'kicked':
      return { kind: 'NOT_MEMBER' };
    default:
      return { kind: 'UNKNOWN', code: 'telegram.chat_member_status' };
  }
}

/** The port: one `getChatMember`, through the named bot's own token. Never throws. */
export interface ChatMemberReader {
  read(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly chatId: string;
      readonly telegramUserId: string;
    },
  ): Promise<ChannelMembershipAnswer>;
}

export interface ChannelMembershipDeps {
  readonly reader: ChatMemberReader;
  /** The tenant's `telegram.channels`, read through the settings resolver. */
  readonly channels: (scope: TenantContext) => Promise<readonly TelegramChannel[]>;
  readonly opsEvents: Pick<OperationalEventRecorder, 'record'>;
  /** Optional so a unit test of the rule need not model the log. */
  readonly conditions?: OpenConditionReader;
  readonly clock: Clock;
  readonly logger: Logger;
}

interface CachedAnswer {
  readonly answer: ChannelMembershipAnswer;
  readonly until: number;
}

interface MembershipRead {
  readonly keepNegative?: boolean;
  readonly answer: ChannelMembershipAnswer;
  /** Null for cached evidence, which can govern access but cannot close an outage. */
  readonly startedAt: Date | null;
}

export class ChannelMembershipService {
  /**
   * Answers, keyed `tenant:bot:channel:user` (brief B6). A Map iterates in insertion
   * order, so deleting before setting keeps the oldest entry first and eviction is one
   * `keys().next()`. Per process on purpose: a second replica costs a second call, never a
   * wrong answer.
   */
  private readonly cache = new Map<string, CachedAnswer>();
  /**
   * The read in flight for each cache key (Codex review of #86). A burst of updates from
   * one customer — or a check button pressed twice — shares one `getChatMember` per
   * channel instead of starting one each, which would spend the bot's API quota and turn
   * later checks UNKNOWN. Removed when the read settles, whatever it answered.
   */
  private readonly inFlight = new Map<string, Promise<MembershipRead>>();
  /**
   * When this process last WROTE the outage for each bot, keyed `tenant:bot`. Kept apart
   * from `outageRecordedHere` (Codex review of #86): a recovery clears the latter and never
   * this, so a channel that flaps between an answer and none is written at most once a
   * minute, not once per flap.
   */
  private readonly unavailableWrittenAt = new Map<string, number>();
  /** Latest local failure, including observations inside the log throttle, keyed `tenant:bot`. */
  private readonly lastObservedFailure = new Map<string, Date>();
  /** When each bot's open outage was last looked for, keyed the same way. */
  private readonly outageLookedForAt = new Map<string, number>();

  constructor(private readonly deps: ChannelMembershipDeps) {}

  /**
   * The REQUIRED channels Telegram says this customer is not in, in configured order.
   *
   * Optional channels are never asked about (B1). UNKNOWN counts as satisfied (B5). With
   * `fresh`, a cached NOT_MEMBER or UNKNOWN is asked again — the check button — while a
   * cached MEMBER still stands.
   *
   * The operations condition is per BOT, not per channel (Codex review of #86): it names
   * the channels that could not be checked in its context, and it is recovered by the
   * first turn in which every REQUIRED channel of that bot answered. So an operator who
   * fixes the problem by correcting a channel's id or handle, or by removing it, recovers
   * the condition — a key naming the old identity would never be asked about again.
   */
  async missingRequired(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly telegramUserId: string;
      readonly fresh: boolean;
    },
  ): Promise<TelegramChannel[]> {
    const startedAt = this.deps.clock.now().getTime();
    const required = (await this.deps.channels(scope)).filter((channel) => channel.mandatory);
    const checks = await Promise.all(
      required.map((channel) => this.answerFor(scope, input, channel)),
    );
    const nowMs = this.deps.clock.now().getTime();
    const unknown = required.flatMap((channel, index) => {
      const answer = checks[index]?.answer;
      return answer?.kind === 'UNKNOWN'
        ? [
            {
              channel: telegramChannelIdentity(channel),
              reason: answer.code,
              cause: answer.cause ?? membershipFailureCauseOf(answer.code),
              ...(answer.observation === undefined ? {} : { observation: answer.observation }),
            },
          ]
        : [];
    });
    const outages = unknown.filter((item) => item.cause !== 'CUSTOMER_UNRESOLVED');
    const unresolved = checks.filter(
      (check) =>
        check.startedAt !== null &&
        check.answer.kind === 'UNKNOWN' &&
        check.answer.cause === 'CUSTOMER_UNRESOLVED',
    );
    if (unresolved.length > 0) {
      // A lookup failure for one user neither opens nor recovers a bot-wide outage.
      const code = 'channels.membership_customer_unresolved';
      await this.recordQuietly(scope, {
        code,
        severity: 'INFO',
        message: REMEDY.CUSTOMER_UNRESOLVED,
        context: {
          botInstanceId: input.botInstanceId,
          cause: 'CUSTOMER_UNRESOLVED',
          channelCount: unresolved.length,
        },
        dedupeKey: opsAggregationKey(`${code}:${input.botInstanceId}`, new Date(nowMs)),
      });
    }
    if (outages.length > 0) {
      await this.unavailable(scope, input.botInstanceId, outages, nowMs);
    } else if (unknown.length === 0 && checks.every((check) => check.startedAt !== null)) {
      // A shared read can have started before this turn. Every channel must have been
      // checked after the failure, so use the earliest evidence, including configuration.
      const earliest = Math.min(
        startedAt,
        ...checks.map((check) => check.startedAt?.getTime() ?? startedAt),
      );
      await this.available(scope, input.botInstanceId, nowMs, new Date(earliest));
    }
    return required.filter(
      (_, index) =>
        checks[index]?.answer.kind === 'NOT_MEMBER' || checks[index]?.keepNegative === true,
    );
  }

  private async answerFor(
    scope: TenantContext,
    input: {
      readonly botInstanceId: string;
      readonly telegramUserId: string;
      readonly fresh: boolean;
    },
    channel: TelegramChannel,
  ): Promise<MembershipRead> {
    const identity = telegramChannelIdentity(channel);
    const key = `${scope.tenantId}:${input.botInstanceId}:${identity}:${input.telegramUserId}`;
    const cached = this.cache.get(key);
    if (
      cached !== undefined &&
      cached.until > this.deps.clock.now().getTime() &&
      (!input.fresh || cached.answer.kind === 'MEMBER')
    ) {
      return { answer: cached.answer, startedAt: null };
    }
    // A read already under way began after the cache went stale, so it is as fresh as a
    // new one would be — the check button shares it too.
    const pending = this.inFlight.get(key);
    if (pending !== undefined) return pending;

    const startedAt = this.deps.clock.now();
    const read = this.read(scope, input, identity).then((answer) => {
      // An individual lookup error cannot erase a still-valid explicit "left".
      // It cannot extend that evidence either. A genuine outage still fails open.
      if (
        answer.kind === 'UNKNOWN' &&
        answer.cause === 'CUSTOMER_UNRESOLVED' &&
        cached?.answer.kind === 'NOT_MEMBER' &&
        cached.until > this.deps.clock.now().getTime()
      )
        return { answer, startedAt, keepNegative: true };
      this.remember(key, answer, this.deps.clock.now().getTime());
      return { answer, startedAt };
    });
    this.inFlight.set(key, read);
    try {
      return await read;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async read(
    scope: TenantContext,
    input: { readonly botInstanceId: string; readonly telegramUserId: string },
    identity: string,
  ): Promise<ChannelMembershipAnswer> {
    try {
      return await this.deps.reader.read(scope, {
        botInstanceId: input.botInstanceId,
        chatId: identity,
        telegramUserId: input.telegramUserId,
      });
    } catch {
      return { kind: 'UNKNOWN', code: 'nexa.reader_threw' };
    }
  }

  private remember(key: string, answer: ChannelMembershipAnswer, nowMs: number) {
    const ttl =
      answer.kind === 'MEMBER'
        ? CHANNEL_MEMBER_CACHE_MS
        : answer.kind === 'NOT_MEMBER'
          ? CHANNEL_NOT_MEMBER_CACHE_MS
          : CHANNEL_UNKNOWN_CACHE_MS;
    this.cache.delete(key);
    this.cache.set(key, { answer, until: nowMs + ttl });
    while (this.cache.size > CHANNEL_MEMBERSHIP_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /** B5: an operator is told a channel is not being enforced — at most once a minute. */
  private async unavailable(
    scope: TenantContext,
    botInstanceId: string,
    unknown: readonly {
      readonly channel: string;
      readonly reason: string;
      readonly cause: MembershipFailureCause;
      readonly observation?: Readonly<Record<string, unknown>>;
    }[],
    nowMs: number,
  ) {
    const key = `${scope.tenantId}:${botInstanceId}`;
    const last = this.unavailableWrittenAt.get(key);
    const observed = new Date(nowMs);
    this.lastObservedFailure.set(key, observed);
    if (last !== undefined && nowMs - last < CHANNEL_MEMBERSHIP_RECORD_INTERVAL_MS) return;
    this.unavailableWrittenAt.set(key, nowMs);
    const channels = unknown.map((item) => item.channel);
    const reasons = unknown.map((item) => item.reason);
    const causes = unknown.map((item) => item.cause);
    const lead = MEMBERSHIP_FAILURE_CAUSES.find((cause) => causes.includes(cause)) ?? 'OTHER';
    const categories = [...new Set(reasons.map(membershipFailureCategory))];
    const transportObservations = unknown.flatMap(({ observation }) =>
      observation === undefined ? [] : [observation],
    );
    this.deps.logger.warn(
      {
        tenantId: scope.tenantId,
        botInstanceId,
        reasons,
        causes,
        categories,
        transportObservations,
      },
      'channel membership could not be checked; failing open',
    );
    const recorded = await this.recordQuietly(scope, {
      code: CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      severity: 'WARN',
      message:
        'The bot could not check membership of a required channel; the channel is not being ' +
        `enforced. ${REMEDY[lead]}`,
      context: { botInstanceId, channels, reasons, causes, categories, transportObservations },
      dedupeKey: unavailableKey(botInstanceId),
    });
    if (recorded === undefined && this.lastObservedFailure.get(key) === observed) {
      this.lastObservedFailure.delete(key);
    }
  }

  /** B5: recovered when every required channel answers — here, or after another process. */
  private async available(
    scope: TenantContext,
    botInstanceId: string,
    nowMs: number,
    recoversBefore: Date,
  ) {
    const key = `${scope.tenantId}:${botInstanceId}`;
    const observed = this.lastObservedFailure.get(key);
    if (observed !== undefined) {
      if (observed >= recoversBefore) return;
      await this.recordRecovery(scope, botInstanceId, recoversBefore);
      if (this.lastObservedFailure.get(key) === observed) this.lastObservedFailure.delete(key);
      return;
    }
    const conditions = this.deps.conditions;
    if (conditions === undefined) return;
    const last = this.outageLookedForAt.get(key);
    if (last !== undefined && nowMs - last < CHANNEL_MEMBERSHIP_RECORD_INTERVAL_MS) return;
    this.outageLookedForAt.set(key, nowMs);
    let open: string[];
    try {
      open = await conditions.openConditions(scope, [unavailableKey(botInstanceId)]);
    } catch (error) {
      this.deps.logger.warn(
        { err: diagnosticError(error, (cause) => databaseFailureKind(cause) ?? 'unexpected') },
        'channel outage could not be looked up',
      );
      return;
    }
    if (open.includes(CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE)) {
      await this.recordRecovery(scope, botInstanceId, recoversBefore);
    }
  }

  private async recordRecovery(scope: TenantContext, botInstanceId: string, recoversBefore: Date) {
    await this.recordQuietly(scope, {
      code: CHANNEL_MEMBERSHIP_RECOVERED_CODE,
      severity: 'INFO',
      message: 'No required channel has an unresolved membership check.',
      context: { botInstanceId },
      // Its own key: the recorder dedupes on the key alone, so a recovery written under
      // the outage's key would land ON the outage row rather than resolve it.
      dedupeKey: `${CHANNEL_MEMBERSHIP_RECOVERED_CODE}:${botInstanceId}`,
      recoversCode: CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
      recoversDedupeKey: unavailableKey(botInstanceId),
      recoversBefore,
    });
  }

  /** The customer's turn never fails because the operations log could not be written. */
  private async recordQuietly(
    scope: TenantContext,
    event: Parameters<OperationalEventRecorder['record']>[1],
  ) {
    try {
      return await this.deps.opsEvents.record(scope, event);
    } catch (error) {
      this.deps.logger.warn(
        { err: diagnosticError(error, (cause) => databaseFailureKind(cause) ?? 'unexpected') },
        'channel membership condition not recorded',
      );
      return undefined;
    }
  }
}

/** The outage's dedupe key for one bot, named by its code. */
function unavailableKey(botInstanceId: string): string {
  return `${CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE}:${botInstanceId}`;
}
