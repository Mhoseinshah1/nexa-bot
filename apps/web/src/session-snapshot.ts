import { useCallback, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SessionResponse } from '@nexa/contracts';

// Reading the shell's session must not replace its revalidation function,
// even when a page invalidates the session directly after a write.
export function useSessionSnapshot() {
  const client = useQueryClient();
  return useSyncExternalStore(
    useCallback(
      (update: () => void) =>
        client.getQueryCache().subscribe(({ query }) => {
          if (query.queryKey[0] === 'session') update();
        }),
      [client],
    ),
    () => client.getQueryData<SessionResponse | null>(['session']),
  );
}
