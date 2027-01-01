import { useEffect, useState, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { SessionResponse } from '@nexa/contracts';
import { sameAccess } from './queue-refresh';
import { createQueryClient } from './query-client';

// A submitted write may settle after an account switch. Let it finish on
// its original client. Even a late setQueryData cannot seed the new cache.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [{ client, generation }, replace] = useState(() => ({
    client: createQueryClient(),
    generation: 0,
  }));
  useEffect(() => {
    const session = () => client.getQueryData<SessionResponse | null>(['session']);
    let previous = session();
    let ended = false;
    return client.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        event.query.queryKey[0] !== 'session'
      )
        return;
      const next = session();
      if (previous && !next) ended = true;
      if (next && (ended || (previous && !sameAccess(previous, next)))) {
        const fresh = createQueryClient();
        fresh.setQueryData(['session'], next);
        replace({ client: fresh, generation: generation + 1 });
      }
      previous = next;
    });
  }, [client, generation]);
  return (
    <QueryClientProvider key={generation} client={client}>
      {children}
    </QueryClientProvider>
  );
}
