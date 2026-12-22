import { describe, expect, it, vi } from 'vitest';
import type { DigitalRefundAttempt } from '../../apps/api/src/modules/commerce/payments/application/digital-refund-attempt.js';
import {
  readDigitalStarsRefundHistory,
  type DigitalStarsHistoryEntry,
  type DigitalStarsHistoryPage,
} from '../../apps/api/src/modules/commerce/payments/application/digital-stars-refund-history.js';

const attempt: DigitalRefundAttempt = {
  refundId: 'refund',
  attemptKey: 'refund:1',
  n: 1,
  state: 'UNKNOWN',
  createdAt: new Date(101_000),
  requestSentAt: new Date(101_000),
  nextActionAt: null,
  inquiryCount: 0,
  escalatedAt: null,
  botActive: true,
  providerAlreadyRefunded: false,
  charge: {
    tenantId: 'tenant',
    paymentId: 'payment',
    telegramUserId: '7001',
    botInstanceId: 'bot',
    chargeId: 'charge-a',
    chargeAt: new Date(100_000),
    amountMinor: 40n,
    currency: 'XTR',
  },
};
const readAt = new Date(120_000);
const witness = {
  id: attempt.charge.chargeId,
  direction: 'OUTGOING',
  recipientTelegramUserId: attempt.charge.telegramUserId,
  amountXtr: attempt.charge.amountMinor,
  nanostarAmount: 0,
  occurredAtSeconds: 105,
} satisfies DigitalStarsHistoryEntry;

function page(entries: readonly DigitalStarsHistoryEntry[]): DigitalStarsHistoryPage {
  return {
    tenantId: attempt.charge.tenantId,
    botInstanceId: attempt.charge.botInstanceId,
    entries,
  };
}

function fillers(offset = 0, occurredAtSeconds = 120): DigitalStarsHistoryEntry[] {
  return Array.from({ length: 100 }, (_, index) => ({
    ...witness,
    id: `unrelated-${String(offset + index)}`,
    occurredAtSeconds,
  }));
}

const signal = () => new AbortController().signal;

describe('authoritative Stars refund history scan', () => {
  it('covers all interval pages and rechecks them before accepting an exact outgoing witness', async () => {
    const first = page(fillers());
    const second = page([witness, { ...witness, direction: 'INCOMING', occurredAtSeconds: 100 }]);
    const read = vi.fn(async (offset: number) => (offset === 0 ? first : second));
    await expect(readDigitalStarsRefundHistory(attempt, read, readAt, signal())).resolves.toEqual({
      kind: 'OUTGOING_TRANSACTION',
      charge: attempt.charge,
    });
    expect(read.mock.calls.map(([offset]) => offset)).toEqual([0, 100, 0, 100, 0]);
  });

  it('tolerates a host clock up to 30 s behind Telegram, and no more', async () => {
    const read = (occurredAtSeconds: number) =>
      readDigitalStarsRefundHistory(
        attempt,
        async () => page([{ ...witness, occurredAtSeconds }]),
        readAt,
        signal(),
      );
    expect(await read(150)).toMatchObject({ kind: 'OUTGOING_TRANSACTION' });
    expect(await read(151)).toBeNull();
  });

  it('covers an oldest-first provider history through its final page', async () => {
    const first = page(fillers(0, 95));
    const second = page([witness, { ...witness, id: 'later', occurredAtSeconds: 115 }]);
    const read = vi.fn(async (offset: number) => (offset === 0 ? first : second));
    await expect(readDigitalStarsRefundHistory(attempt, read, readAt, signal())).resolves.toEqual({
      kind: 'OUTGOING_TRANSACTION',
      charge: attempt.charge,
    });
    expect(read.mock.calls.map(([offset]) => offset)).toEqual([0, 100, 0, 100, 0]);
  });

  it('cannot convert empty history or the original incoming charge into a retry witness', async () => {
    const none = vi.fn(async () => page([]));
    const incoming = vi.fn(async () => page([{ ...witness, direction: 'INCOMING' }]));
    await expect(
      readDigitalStarsRefundHistory(attempt, none, readAt, signal()),
    ).resolves.toBeNull();
    await expect(
      readDigitalStarsRefundHistory(attempt, incoming, readAt, signal()),
    ).resolves.toBeNull();
  });

  it.each([
    { mismatch: { recipientTelegramUserId: 'other-user' } },
    { mismatch: { amountXtr: 41n } },
    { mismatch: { nanostarAmount: 1 } },
    { mismatch: { occurredAtSeconds: 151 } },
  ])('does not accept an inconsistent matching charge (%o)', async ({ mismatch }) => {
    const read = vi.fn(async () => page([{ ...witness, ...mismatch }]));
    await expect(
      readDigitalStarsRefundHistory(attempt, read, readAt, signal()),
    ).resolves.toBeNull();
  });

  it('rejects apparent matches from other bots or scopes', async () => {
    for (const scope of [{ tenantId: 'other-tenant' }, { botInstanceId: 'other-bot' }]) {
      const read = vi.fn(async () => ({ ...page([witness]), ...scope }));
      await expect(
        readDigitalStarsRefundHistory(attempt, read, readAt, signal()),
      ).resolves.toBeNull();
    }
  });

  it('fails closed if a later page fails, repeats rows or expands beyond the bounded scan', async () => {
    const first = page([...fillers().slice(0, 99), witness]);
    const interrupted = vi.fn(async (offset: number) => (offset === 0 ? first : null));
    const repeated = vi.fn(async () => first);
    const truncated = vi.fn(async (offset: number) =>
      offset === 0 ? first : page(fillers(offset, 105)),
    );
    for (const read of [interrupted, repeated, truncated]) {
      await expect(
        readDigitalStarsRefundHistory(attempt, read, readAt, signal()),
      ).resolves.toBeNull();
    }
    expect(truncated).toHaveBeenCalledTimes(20);
  });

  it('refuses a page set that moves even after an apparent complete read', async () => {
    const original = page([witness]);
    const moved = page([{ ...witness, id: 'later-transfer', occurredAtSeconds: 120 }, witness]);
    const read = vi
      .fn()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(moved);
    await expect(
      readDigitalStarsRefundHistory(attempt, read, readAt, signal()),
    ).resolves.toBeNull();
  });
});
