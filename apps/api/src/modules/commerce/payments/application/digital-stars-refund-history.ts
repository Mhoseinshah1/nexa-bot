import { TELEGRAM_CHARGE_CLOCK_SKEW_MS } from '@nexa/contracts';
import type { DigitalRefundAttempt, DigitalRefundObservation } from './digital-refund-attempt.js';

export interface DigitalStarsHistoryEntry {
  readonly id: string;
  readonly direction: 'INCOMING' | 'OUTGOING';
  readonly recipientTelegramUserId: string | null;
  readonly amountXtr: bigint;
  /** The optional provider fraction, normalized to zero when omitted. */
  readonly nanostarAmount: number;
  readonly occurredAtSeconds: number;
}

export interface DigitalStarsHistoryPage {
  /** Identity of the bot used by the authorized reader. */
  readonly tenantId: string;
  readonly botInstanceId: string;
  readonly entries: readonly DigitalStarsHistoryEntry[];
}

type ReadPage = (
  offset: number,
  limit: number,
  signal: AbortSignal,
) => Promise<DigitalStarsHistoryPage | null>;

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/**
 * An offset scan yields a positive witness only after covering and rechecking the
 * entire interval beginning at the verified charge. A moving or truncated scan
 * leaves the financial outcome unknown, including when a candidate appeared.
 */
export async function readDigitalStarsRefundHistory(
  attempt: DigitalRefundAttempt,
  readPage: ReadPage,
  readAt: Date,
  signal: AbortSignal,
): Promise<Extract<DigitalRefundObservation, { kind: 'OUTGOING_TRANSACTION' }> | null> {
  const { charge } = attempt;
  const from = Math.floor(charge.chargeAt.getTime() / 1000);
  // F-01: a host behind Telegram reads the newest entry as dated in its future. Refusing it would
  // leave a busy bot's refund unverifiable for as long as the clocks disagree.
  const to = Math.floor((readAt.getTime() + TELEGRAM_CHARGE_CLOCK_SKEW_MS) / 1000);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from <= 0 || from > to) {
    return null;
  }

  const pages: DigitalStarsHistoryEntry[][] = [];
  const seen = new Set<string>();
  let lastTime: number | undefined;
  let direction: -1 | 1 | undefined;
  let witness = false;
  let covered = false;
  for (let index = 0; index < MAX_PAGES; index += 1) {
    if (signal.aborted) return null;
    const page = await readPage(index * PAGE_SIZE, PAGE_SIZE, signal);
    if (!matchesBot(page, attempt) || page.entries.length > PAGE_SIZE) return null;
    const snapshot = page.entries.map((entry) => ({ ...entry }));
    pages.push(snapshot);
    for (const entry of snapshot) {
      const rowKey = `${entry.direction}:${entry.id}`;
      if (
        entry.id.length === 0 ||
        !Number.isSafeInteger(entry.occurredAtSeconds) ||
        entry.occurredAtSeconds <= 0 ||
        entry.occurredAtSeconds > to ||
        seen.has(rowKey)
      )
        return null;
      if (lastTime !== undefined && lastTime !== entry.occurredAtSeconds) {
        const step = entry.occurredAtSeconds < lastTime ? -1 : 1;
        if (direction !== undefined && step !== direction) return null;
        direction = step;
      }
      lastTime = entry.occurredAtSeconds;
      seen.add(rowKey);
      if (
        entry.occurredAtSeconds < from ||
        entry.id !== charge.chargeId ||
        entry.direction !== 'OUTGOING'
      )
        continue;
      if (
        entry.recipientTelegramUserId !== charge.telegramUserId ||
        entry.amountXtr !== charge.amountMinor ||
        entry.nanostarAmount !== 0
      )
        return null;
      witness = true;
    }
    if (
      snapshot.length < PAGE_SIZE ||
      (direction === -1 && lastTime !== undefined && lastTime < from)
    ) {
      covered = true;
      break;
    }
  }

  if (!covered || !witness) return null;
  for (const [index, original] of pages.entries()) {
    if (signal.aborted) return null;
    const page = await readPage(index * PAGE_SIZE, PAGE_SIZE, signal);
    if (!matchesBot(page, attempt) || !samePage(original, page.entries)) return null;
  }
  if (signal.aborted) return null;
  const anchor = await readPage(0, PAGE_SIZE, signal);
  const first = pages[0];
  return !signal.aborted &&
    first !== undefined &&
    matchesBot(anchor, attempt) &&
    samePage(first, anchor.entries)
    ? { kind: 'OUTGOING_TRANSACTION', charge }
    : null;
}

function matchesBot(
  page: DigitalStarsHistoryPage | null,
  { charge }: DigitalRefundAttempt,
): page is DigitalStarsHistoryPage {
  return (
    page !== null &&
    page.tenantId === charge.tenantId &&
    page.botInstanceId === charge.botInstanceId
  );
}

function samePage(
  a: readonly DigitalStarsHistoryEntry[],
  b: readonly DigitalStarsHistoryEntry[],
): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        entry.id === other.id &&
        entry.direction === other.direction &&
        entry.recipientTelegramUserId === other.recipientTelegramUserId &&
        entry.amountXtr === other.amountXtr &&
        entry.nanostarAmount === other.nanostarAmount &&
        entry.occurredAtSeconds === other.occurredAtSeconds
      );
    })
  );
}
