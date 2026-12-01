import type { TenantContext } from '@nexa/contracts';
import type { Container } from '../../container.js';
import type { AdoptionRuntimeFacts } from '../../modules/commerce/legacy-adoption/application/legacy-adoption-ports.js';
import {
  RickpanelInventoryReader,
  createdAtFormat,
} from '../../modules/platform/providers/infrastructure/rickpanel-inventory.js';

export interface Account extends AdoptionRuntimeFacts {
  readonly exact: string;
  readonly createdAt: number | null;
}

export type PanelInventory = ReadonlyMap<string, readonly Account[]>;

export async function readPanel(
  container: Container,
  scope: TenantContext,
  panelId: string,
): Promise<PanelInventory | null> {
  const source = container.rickpanelInventorySource({ inventoryGetOnly: true });
  const reader = new RickpanelInventoryReader();
  const result = await source.withReadSession(
    scope,
    panelId,
    async ({ target, http }) => {
      const options = { overlap: 10, subscriptionLinks: true };
      const first = await reader.walk(target, http, options);
      if (!first.ok || !first.consistent || !first.coverage?.gapFree) return null;
      const second = await reader.walk(target, http, options);
      if (
        !second.ok ||
        !second.consistent ||
        !second.coverage?.gapFree ||
        first.accounts.length !== second.accounts.length
      )
        return null;
      const observedAt = container.clock.now();
      const accounts = new Map<string, Account[]>();
      for (const row of second.accounts) {
        const exact = row.providerUsername;
        const before = first.coverage.createdAt.get(exact);
        const after = second.coverage.createdAt.get(exact);
        if (before?.size !== 1 || after?.size !== 1) return null;
        const raw = [...after][0]!;
        if (!before.has(raw)) return null;
        const stamp = createdAtFormat(raw).base === 'OFFSET' ? Date.parse(raw) : Number.NaN;
        const account = {
          exact,
          observedAt,
          state: row.state,
          usage: row.usage,
          createdAt: Number.isFinite(stamp) ? stamp : null,
          subscriptionUrl: second.subscriptionLinks?.get(exact) ?? null,
        };
        const key = row.username.toLowerCase();
        const others = accounts.get(key) ?? [];
        others.push(account);
        accounts.set(key, others);
      }
      return accounts;
    },
    (client) => ({
      send: (request) =>
        request.method === 'GET' && request.effect === 'READ'
          ? client.send(request)
          : Promise.resolve({ ok: false, failure: 'BLOCKED_TARGET', status: null }),
    }),
  );
  return result.ok && result.refusedWrites === 0 ? result.value : null;
}
