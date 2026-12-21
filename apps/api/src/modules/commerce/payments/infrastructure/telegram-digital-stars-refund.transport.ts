import { z } from 'zod';
import type { Clock, TenantContext } from '@nexa/contracts';
import {
  telegramGetStarTransactions,
  telegramRefundStarPayment,
} from '../../../../infrastructure/telegram/send-message.js';
import type {
  DigitalRefundAttempt,
  DigitalRefundAttemptTransport,
} from '../application/digital-refund-attempt.js';
import {
  readDigitalStarsRefundHistory,
  type DigitalStarsHistoryEntry,
} from '../application/digital-stars-refund-history.js';

const partner = z.object({ type: z.string().min(1), user: z.unknown().optional() });
const telegramUser = z.object({ id: z.number().int().positive() });
const historyPage = z.object({
  transactions: z
    .array(
      z.object({
        id: z.string().min(1),
        amount: z.number().int().nonnegative(),
        nanostar_amount: z.number().int().min(0).max(999_999_999).default(0),
        date: z.number().int().positive(),
        source: partner.optional(),
        receiver: partner.optional(),
      }),
    )
    .max(100),
});

/** Uses only credentials bound to the tenant and bot that took the original charge. */
export class TelegramDigitalStarsRefundTransport implements DigitalRefundAttemptTransport {
  constructor(
    private readonly bots: {
      tokenForBotInstance(scope: TenantContext, botInstanceId: string): Promise<string | null>;
    },
    private readonly clock: Clock,
    private readonly apiBaseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  async send(attempt: DigitalRefundAttempt, signal: AbortSignal) {
    const request = await this.requestFor(attempt, signal);
    if (request === null) return undefined;
    const { attemptKey, charge } = attempt;
    if (
      await telegramRefundStarPayment({
        ...request,
        telegramUserId: charge.telegramUserId,
        telegramPaymentChargeId: charge.chargeId,
      })
    )
      return { kind: 'EXACT_TRUE' as const, attemptKey, charge };
    return undefined;
  }

  async read(attempt: DigitalRefundAttempt, signal: AbortSignal) {
    const request = await this.requestFor(attempt, signal);
    if (request === null) return null;
    const { tenantId, botInstanceId } = attempt.charge;
    return readDigitalStarsRefundHistory(
      attempt,
      async (offset, limit, pageSignal) => {
        const raw = await telegramGetStarTransactions({
          ...request,
          offset,
          limit,
          signal: pageSignal,
        });
        const entries = normalizePage(raw);
        return entries === null ? null : { tenantId, botInstanceId, entries };
      },
      this.clock.now(),
      signal,
    );
  }

  private async requestFor(attempt: DigitalRefundAttempt, signal: AbortSignal) {
    const { tenantId, botInstanceId } = attempt.charge;
    if (signal.aborted) return null;
    const scope = {
      tenantId: tenantId as TenantContext['tenantId'],
      botInstanceId: botInstanceId as TenantContext['botInstanceId'],
    };
    const token = await this.bots.tokenForBotInstance(scope, botInstanceId);
    return token === null || signal.aborted
      ? null
      : { token, apiBaseUrl: this.apiBaseUrl, timeoutMs: this.timeoutMs, signal };
  }
}

function normalizePage(raw: unknown): readonly DigitalStarsHistoryEntry[] | null {
  const parsed = historyPage.safeParse(raw);
  if (!parsed.success) return null;
  const result: DigitalStarsHistoryEntry[] = [];
  for (const { id, amount, nanostar_amount, date, source, receiver } of parsed.data.transactions) {
    if ((source === undefined) === (receiver === undefined)) return null;
    const user = receiver?.type === 'user' ? telegramUser.safeParse(receiver.user) : null;
    if (user?.success === false) return null;
    result.push({
      id,
      amountXtr: BigInt(amount),
      nanostarAmount: nanostar_amount,
      occurredAtSeconds: date,
      direction: receiver === undefined ? 'INCOMING' : 'OUTGOING',
      recipientTelegramUserId: user?.success === true ? String(user.data.id) : null,
    });
  }
  return result;
}
