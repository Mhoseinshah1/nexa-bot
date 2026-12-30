import type { TenantContext } from '@nexa/contracts';
import type { RickpanelInventorySource } from '../../../platform/legacy-importer/infrastructure/rickpanel-inventory-source.js';
import { DEFAULT_PANEL_READ_POLICY } from '../../../platform/legacy-importer/infrastructure/rickpanel-read-session.js';
import {
  RickpanelInventoryReader,
  INVENTORY_DEFAULT_MAX_PAGES,
  type RickpanelInventoryOutcome,
} from '../../../platform/providers/infrastructure/rickpanel-inventory.js';

/** Only closed codes and aggregate evidence leave this boundary. In particular no links or usernames. */
export function scanEvidence(outcome: RickpanelInventoryOutcome) {
  if (!outcome.ok)
    return {
      complete: false,
      reason: outcome.pagination ?? outcome.failure,
      httpStatus: outcome.status,
      phase: outcome.phase ?? 'PAGES',
    };
  return {
    complete: outcome.complete,
    reason: outcome.complete ? null : outcome.reason,
    walks: [outcome.evidence.first, outcome.evidence.second],
  };
}

export const INVENTORY_BUDGET_MS = 600_000;

export async function scanHistoricalInventory(
  scope: TenantContext,
  panelId: string,
  source: RickpanelInventorySource,
  signal?: AbortSignal,
) {
  let revision: string | undefined;
  const progress = {
    attempts: 0,
    walksStarted: 0,
    pagesRequested: 0,
    pageRequestsSent: 0,
    requestCount: 0,
    maxRetries: DEFAULT_PANEL_READ_POLICY.maxRetries,
    maxPagesPerWalk: INVENTORY_DEFAULT_MAX_PAGES,
    budgetMs: INVENTORY_BUDGET_MS,
  };
  try {
    const scan = await source.withReadSession(
      scope,
      panelId,
      ({ target, http }) => {
        const identity = target.authenticationScope;
        if (!identity || identity.tenantId !== scope.tenantId || identity.panelId !== panelId)
          throw new Error('Unverified panel');
        revision = identity.credentialRevision;
        progress.attempts++;
        return new RickpanelInventoryReader().listAll(
          target,
          {
            exchangeToken: (form) => {
              progress.walksStarted++;
              return http.exchangeToken(form);
            },
            listUsersPage: (bearer, offset, limit) => {
              progress.pagesRequested++;
              return http.listUsersPage(bearer, offset, limit);
            },
            readUser: (bearer, name) => http.readUser(bearer, name),
          },
          { pageSize: source.pageSize() },
        );
      },
      (client) => ({
        send: (request) => {
          progress.requestCount++;
          if (request.method === 'GET') progress.pageRequestsSent++;
          return client.send(request);
        },
      }),
    );
    if (!scan.ok)
      return {
        ok: false as const,
        diagnostics: { ...progress, complete: false, reason: scan.failure },
      };
    const diagnostics = { ...progress, ...scanEvidence(scan.value), load: scan.load };
    if (scan.refusedWrites !== 0)
      return {
        ok: false as const,
        diagnostics: { ...diagnostics, complete: false, reason: 'REFUSED_WRITE' },
      };
    if (!scan.value.ok || !scan.value.complete) return { ok: false as const, diagnostics };
    return { ok: true as const, diagnostics, accounts: scan.value.accounts, revision };
  } catch {
    return {
      ok: false as const,
      diagnostics: {
        ...progress,
        complete: false,
        reason: signal?.aborted ? 'BUDGET_EXHAUSTED' : 'READ_SESSION_INTERRUPTED',
      },
    };
  }
}
