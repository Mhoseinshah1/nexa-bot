import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../apps/web/src/api/client';
import {
  pollBulk,
  pollCompaction,
  pollRestores,
  pollService,
} from '../../apps/web/src/operation-polling';
import { watchCooldown } from '../../apps/web/src/pages/rickpanel-blocks';
import { createQueryClient } from '../../apps/web/src/query-client';

describe('operation status reads', () => {
  it.each([
    [pollBulk, { operation: { state: 'RUNNING' } }, { operation: { state: 'COMPLETED' } }],
    [pollService, { operations: [{ state: 'IN_FLIGHT' }] }, { operations: [{ state: 'UNKNOWN' }] }],
    [pollRestores, { restores: [{ state: 'VERIFYING' }] }, { restores: [] }],
    [pollCompaction, { run: { state: 'RUNNING' } }, { run: { state: 'FAILED' } }],
  ] as const)(
    'backs off before consulting retained results and stops at completion (%#)',
    (poll, active, done) => {
      const at = (data: unknown, error: unknown = null) => poll({ state: { data, error } });
      for (const data of [undefined, active]) {
        expect(at(data, new ApiError(403, 'access.permission_denied', ''))).toBe(false);
        for (const error of [
          new ApiError(502, 'bad', ''),
          new ApiError(408, 'timeout', ''),
          new ApiError(429, 'busy', ''),
          new ApiError(403, 'auth.tenant_suspended', ''),
          new TypeError('offline'),
        ]) {
          expect(at(data, error)).toBe(30000);
        }
      }
      expect(at(active)).toBe(5000);
      expect(at(done)).toBe(false);
    },
  );

  it('does not retry a refused GET', async () => {
    const client = createQueryClient();
    const read = vi.fn().mockRejectedValue(new ApiError(403, 'access.permission_denied', ''));
    await expect(client.fetchQuery({ queryKey: ['probe'], queryFn: read })).rejects.toMatchObject({
      status: 403,
    });
    expect(read).toHaveBeenCalledTimes(1);
    client.clear();
  });
});

it('stops at the last deadline, restarts on a later one and catches up on return', () => {
  vi.useFakeTimers();
  try {
    const update = vi.fn();
    const stop = watchCooldown(Date.now() + 3000, update);
    vi.advanceTimersByTime(60000);
    expect(update).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    stop();
    const again = watchCooldown(Date.now() + 3000, update);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(8000);
    expect(update).toHaveBeenCalledTimes(5);
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenLastCalledWith(Date.now());
    expect(vi.getTimerCount()).toBe(0);
    again();
  } finally {
    Reflect.deleteProperty(document, 'visibilityState');
    vi.useRealTimers();
  }
});
