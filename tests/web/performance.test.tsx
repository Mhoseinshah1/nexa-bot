import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import {
  beginRead,
  localPerformance,
  observePanel,
  prepareCode,
} from '../../apps/web/src/performance';
import { metric } from '../../apps/web/src/pages/performance-section';
import { t } from '../../apps/web/src/i18n/web.fa';

it('bounds tab samples, strips search text, excludes unknown paths and drops late reads on exit', () => {
  expect(beginRead('/users')).toBeUndefined();
  const client = new QueryClient();
  const stop = observePanel(client);
  const now = vi.spyOn(performance, 'now').mockReturnValue(10);
  try {
    const late = beginRead('/users');
    for (let i = 0; i < 300; i++)
      beginRead('/users?search=private-value')?.(undefined, false, true);
    expect(beginRead('/users/private-value')).toBeUndefined();
    expect(beginRead('/auth/session')).toBeUndefined();
    const snapshot = localPerformance();
    expect(snapshot?.reads).toHaveLength(256);
    expect(snapshot?.reads[0]).toMatchObject({ route: '/users', aborted: true, error: false });
    expect(JSON.stringify(snapshot)).not.toContain('private-value');
    now.mockReturnValue(16 * 60_000);
    expect(localPerformance()?.reads).toEqual([]);
    stop();
    late?.(undefined, true, false);
    expect(localPerformance()).toBeUndefined();
  } finally {
    now.mockRestore();
    stop();
    client.clear();
  }
});
it('does not report a tail percentile from a small sample', () => {
  expect(metric([])).toBe(t('web.perf_missing'));
  expect(metric([1, 3, 7, 9])).toBe('۵');
  expect(metric([1, 2], true)).toBe(t('web.perf_few'));
  expect(
    metric(
      Array.from({ length: 20 }, (_, index) => index + 1),
      true,
    ),
  ).toBe('۱۹');
});
it('reports unknown bytes for overlapping code loads', () => {
  const client = new QueryClient();
  const stop = observePanel(client);
  const timing = Object.getOwnPropertyDescriptor(performance, 'getEntriesByType');
  try {
    Object.defineProperty(performance, 'getEntriesByType', {
      configurable: true,
      value: () => [
        {
          startTime: performance.now() + 1,
          name: location.origin + '/assets/sample.js',
          transferSize: 500,
        },
      ],
    });
    const first = prepareCode({});
    const second = prepareCode({});
    first?.();
    second?.();
    prepareCode({})?.();
    expect(localPerformance()?.intents.map((i) => i.bytes)).toEqual([undefined, undefined, 500]);
  } finally {
    if (timing) Object.defineProperty(performance, 'getEntriesByType', timing);
    else Reflect.deleteProperty(performance, 'getEntriesByType');
    stop();
    client.clear();
  }
});
