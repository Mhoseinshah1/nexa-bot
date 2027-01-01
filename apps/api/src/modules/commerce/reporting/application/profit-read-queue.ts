import { CONTROL_ERROR_CODES, NexaError } from '@nexa/contracts';

export const profitReadBusy = () =>
  new NexaError({
    kind: 'RATE_LIMITED',
    code: CONTROL_ERROR_CODES.REPORT_BUSY,
    message: 'Profit reporting is busy. Please try again shortly.',
  });

interface Waiter {
  readonly shop: string;
  readonly admit: () => void;
}

/**
 * Per API process, after permission checks and before any of the profit facts
 * check out a connection. A slot covers three concurrent reads. Reserve one
 * more such share for unrelated traffic wherever the configured pool allows.
 * No sharing of results, connections, or caller context between requests.
 */
export class ProfitReadQueue {
  private active = 0;
  private readonly slots: number;
  private readonly waiting = new Map<string, Set<Waiter>>();
  private queued = 0;

  constructor(
    private readonly poolSize: number,
    private readonly waitMs: number,
  ) {
    this.slots = Math.max(1, Math.floor(poolSize / 3) - 1);
  }

  async run<T>(shop: string, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    if (signal?.aborted) throw profitReadBusy();
    if (this.active < this.slots) this.active += 1;
    else await this.wait(shop, signal);
    try {
      // The socket might have closed in the same tick as admission. A query
      // already executing retains its slot until all its branches settle.
      if (signal?.aborted) throw profitReadBusy();
      return await read();
    } finally {
      this.release();
    }
  }

  private wait(shop: string, signal: AbortSignal | undefined): Promise<void> {
    const line = this.waiting.get(shop) ?? new Set<Waiter>();
    if (line.size >= this.poolSize || this.queued >= 2 * this.poolSize) throw profitReadBusy();
    return new Promise<void>((resolve, reject) => {
      const finish = (admitted: boolean) => {
        if (!line.delete(waiter)) return;
        this.queued -= 1;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (!line.size) this.waiting.delete(shop);
        if (admitted) resolve();
        else reject(profitReadBusy());
      };
      const cancel = () => finish(false);
      const waiter = { shop, admit: () => finish(true) };
      const timer = setTimeout(cancel, this.waitMs);
      timer.unref();
      signal?.addEventListener('abort', cancel, { once: true });
      line.add(waiter);
      this.waiting.set(shop, line);
      this.queued += 1;
    });
  }

  private release(): void {
    // Hand the slot directly to the oldest waiter of the next shop.
    const line = this.waiting.values().next().value;
    const waiter = line?.values().next().value;
    if (!line || !waiter) {
      this.active -= 1;
      return;
    }
    waiter.admit();
    if (line.size) {
      this.waiting.delete(waiter.shop);
      this.waiting.set(waiter.shop, line);
    }
  }
}
