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

/** Canonical (lowercase) name → every account found under it (two exact spellings = two). */
export type PanelInventory = ReadonlyMap<string, readonly Account[]>;

/** Canonical name → the exact spellings to ask the panel for (the canonical name is added). */
export type NeededNames = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * The result of a targeted read: the accounts found, and the canonical names that were READ.
 * A name outside `queried` was never asked about and must never be decided as absent.
 */
export interface TargetedInventory {
  readonly accounts: PanelInventory;
  readonly queried: ReadonlySet<string>;
}

/**
 * The inventory a proof may use for `name` on one panel: null (unread, INVENTORY_INCOMPLETE)
 * unless this read asked the panel about that very name. Absence is only ever an answer.
 */
export function inventoryFor(read: TargetedInventory | null, name: string): PanelInventory | null {
  if (read === null || !read.queried.has(name)) return null;
  return read.accounts;
}

/**
 * Requests SENT by route class, and requests STOPPED before the network. Only `singleUser` can be
 * sent, so `list` and `other` are 0 by construction; they are reported so the operator can check
 * it. `blocked` (and its `blockedList` share) counts attempts the allowlist stopped; any of them
 * fails the read.
 */
export interface PanelRequestCounts {
  singleUser: number;
  list: number;
  other: number;
  blocked: number;
  blockedList: number;
  names: number;
  panels: number;
}

export function emptyPanelRequestCounts(): PanelRequestCounts {
  return { singleUser: 0, list: 0, other: 0, blocked: 0, blockedList: 0, names: 0, panels: 0 };
}

/**
 * The ONLY request the repair may send to RickPanel: `GET api/user/<one path segment>`, no query.
 * `GET api/users` is excluded because the deployed panel documents that it "repairs on the spot"
 * any listed user with no proxies and pushes the change to the nodes. `/sub/...` routes record
 * fetches. Everything else is a write or is not needed.
 */
export const SINGLE_USER_READ = /^api\/user\/[^/?#]+$/u;
const LIST_ROUTE = /^api\/users(?:[/?#]|$)/u;

/** Names per gate lease, so the release's usage loop and Web Admin reads can interleave. */
export const NAMES_PER_CHUNK = 250;

export async function readPanelNames(
  container: Container,
  scope: TenantContext,
  panelId: string,
  names: NeededNames,
  counts: PanelRequestCounts,
): Promise<TargetedInventory | null> {
  const reader = new RickpanelInventoryReader();
  const canonicals = [...names.keys()].sort();
  const accounts = new Map<string, Account[]>();
  const queried = new Set<string>();
  counts.panels += 1;
  for (let offset = 0; offset < canonicals.length; offset += NAMES_PER_CHUNK) {
    const chunk = canonicals.slice(offset, offset + NAMES_PER_CHUNK);
    const source = container.rickpanelInventorySource({ inventoryGetOnly: true });
    let blocked = 0;
    const result = await source.withReadSession(
      scope,
      panelId,
      async ({ target, http }) => {
        const found = new Map<string, Account[]>();
        for (const canonical of chunk) {
          const spellings = [...new Set([canonical, ...(names.get(canonical) ?? [])])].sort();
          const byExact = new Map<string, Account>();
          for (const spelling of spellings) {
            const lookup = await reader.findAccount(target, http, spelling, { recordFacts: true });
            if (!lookup.ok) return null;
            if (!lookup.found) continue;
            if (lookup.facts === undefined) return null;
            const raw = lookup.facts.createdAtRaw;
            const stamp =
              typeof raw === 'string' && createdAtFormat(raw).base === 'OFFSET'
                ? Date.parse(raw)
                : Number.NaN;
            const exact = lookup.account.providerUsername;
            byExact.set(exact, {
              exact,
              observedAt: container.clock.now(),
              state: lookup.account.state,
              usage: lookup.account.usage,
              createdAt: Number.isFinite(stamp) ? stamp : null,
              subscriptionUrl: lookup.facts.subscriptionUrl,
            });
          }
          if (byExact.size > 0) found.set(canonical, [...byExact.values()]);
        }
        return found;
      },
      (client) => ({
        send: (request) => {
          const path = request.path.replace(/^\/+/u, '');
          if (
            request.method === 'GET' &&
            request.effect === 'READ' &&
            SINGLE_USER_READ.test(path)
          ) {
            counts.singleUser += 1;
            return client.send(request);
          }
          // Never sent. Counted, so a defect is visible in the report and fails the read.
          blocked += 1;
          counts.blocked += 1;
          if (LIST_ROUTE.test(path)) counts.blockedList += 1;
          return Promise.resolve({ ok: false, failure: 'BLOCKED_TARGET', status: null });
        },
      }),
    );
    if (!result.ok || result.refusedWrites !== 0 || blocked !== 0 || result.value === null) {
      return null;
    }
    for (const [canonical, list] of result.value) accounts.set(canonical, list);
    for (const canonical of chunk) queried.add(canonical);
    counts.names += chunk.length;
  }
  return { accounts, queried };
}
