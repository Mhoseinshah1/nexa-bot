import { describe, expect, it, vi } from 'vitest';
import { ProfitReadQueue } from '../../apps/api/src/modules/commerce/reporting/application/profit-read-queue';

const busy = { kind: 'RATE_LIMITED', code: 'control.report_busy' };

function hold() {
  let release!: () => void;
  const read = new Promise<void>((done) => {
    release = done;
  });
  return { read: () => read, release };
}

describe('profit read admission', () => {
  it('reserves pool space, rotates waiting shops and keeps each shop FIFO', async () => {
    const queue = new ProfitReadQueue(10, 5000);
    const first = hold();
    const second = hold();
    const a = queue.run('a', undefined, first.read);
    const b = queue.run('b', undefined, second.read);
    const order: string[] = [];
    const others = ['a1', 'a2', 'b1', 'c1', 'b2'].map((name) =>
      queue.run(name.slice(0, 1), undefined, async () => order.push(name)),
    );
    expect(order).toEqual([]);
    second.release();
    await Promise.all([b, ...others]);
    expect(order).toEqual(['a1', 'b1', 'c1', 'a2', 'b2']);
    first.release();
    await a;
  });

  it('drops disconnected readers without disturbing another reader or executing their work', async () => {
    const queue = new ProfitReadQueue(3, 5000);
    const held = hold();
    const running = queue.run('a', undefined, held.read);
    const controller = new AbortController();
    const read = vi.fn(async () => 1);
    const dropped = queue.run('b', controller.signal, read);
    const next = queue.run('b', undefined, async () => 2);
    controller.abort();
    await expect(dropped).rejects.toMatchObject(busy);
    await expect(queue.run('a', controller.signal, read)).rejects.toMatchObject(busy);
    held.release();
    await running;
    await expect(next).resolves.toBe(2);
    expect(read).not.toHaveBeenCalled();
  });

  it('bounds time and queue size, cleans timers, and releases on failure', async () => {
    vi.useFakeTimers();
    try {
      const queue = new ProfitReadQueue(1, 200);
      const held = hold();
      const running = queue.run('a', undefined, held.read);
      const read = vi.fn(async () => 42);
      const waiting = expect(queue.run('a', undefined, read)).rejects.toMatchObject(busy);
      await expect(queue.run('a', undefined, read)).rejects.toMatchObject(busy);
      const other = expect(queue.run('b', undefined, read)).rejects.toMatchObject(busy);
      await expect(queue.run('c', undefined, read)).rejects.toMatchObject(busy);
      await vi.advanceTimersByTimeAsync(201);
      await Promise.all([waiting, other]);
      expect(read).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      held.release();
      await running;
      await expect(
        queue.run('a', undefined, async () => {
          throw new Error('test failure');
        }),
      ).rejects.toThrow('test failure');
      await expect(queue.run('a', undefined, read)).resolves.toBe(42);
    } finally {
      vi.useRealTimers();
    }
  });
});
