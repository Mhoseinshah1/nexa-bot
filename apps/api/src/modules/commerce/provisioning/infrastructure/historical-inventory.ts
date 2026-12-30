import type { TenantContext } from '@nexa/contracts';
import type { RickpanelInventorySource } from '../../../platform/legacy-importer/infrastructure/rickpanel-inventory-source.js';
import {
  RickpanelInventoryReader,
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

export async function scanHistoricalInventory(
  scope: TenantContext,
  panelId: string,
  source: RickpanelInventorySource,
) {
  const scan = await source.withReadSession(scope, panelId, ({ target, http }) =>
    new RickpanelInventoryReader().listAll(target, http, { pageSize: source.pageSize() }),
  );
  if (!scan.ok)
    return { ok: false as const, diagnostics: { complete: false, reason: scan.failure } };
  const diagnostics = { ...scanEvidence(scan.value), load: scan.load, attempts: 1 };
  if (!scan.value.ok || !scan.value.complete || scan.refusedWrites !== 0)
    return { ok: false as const, diagnostics };
  return { ok: true as const, diagnostics, accounts: scan.value.accounts };
}
