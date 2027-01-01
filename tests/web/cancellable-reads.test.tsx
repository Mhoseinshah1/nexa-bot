import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { fetchGlobalSearch } from '../../apps/web/src/api/client';
import { customersQuery } from '../../apps/web/src/pages/users';

it.each(['global', 'customers'])('aborts only after the last %s search observer leaves', (kind) => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_, reject) => {
          const signal = options.signal!;
          signals.push(signal);
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    ),
  );
  const client = new QueryClient();
  function observe(text: string) {
    const customer = customersQuery({
      appliedSearch: text,
      searching: true,
      appliedStatus: null,
      appliedTag: null,
      cursor: undefined,
    });
    return new QueryObserver<unknown>(
      client,
      kind === 'global'
        ? {
            queryKey: ['global-search', text],
            queryFn: ({ signal }) => fetchGlobalSearch(text, signal),
          }
        : {
            ...customer,
            queryFn: async (context) => {
              await customer.queryFn(context);
              return { groups: [] };
            },
          },
    ).subscribe(() => undefined);
  }
  const first = observe('aa');
  const shared = observe('aa');
  first();
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(false);
  shared();
  observe('bb')();
  const last = observe('cc');
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false]);
  last();
  client.clear();
});
