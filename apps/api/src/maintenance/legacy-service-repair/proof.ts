import { isLegacyImportKey } from '@nexa/contracts';
import { canonicalLegacyUsername } from '../../modules/platform/legacy-import/application/legacy-service-matching.js';
import { legacyTelegramId } from '../../modules/platform/legacy-importer/application/decisions.js';
import { LEGACY_NEVER_PAID_STATUSES } from '../../modules/platform/legacy-importer/application/source-port.js';
import type { Account, PanelInventory } from './panel.js';

export interface Invoice {
  key: string;
  revision: number;
  checksum: string;
  evidenced: boolean;
  status: string | null;
  test: boolean | null;
  live: boolean;
  ownerPresent: boolean;
  owner: string | null;
  username: string | null;
  code: string | null;
  soldAt: Date | null;
  shape: string | null;
}

export interface Activity {
  owner: string | null;
  type: string | null;
  at: number | null;
  checksum: string;
}
export interface Verdict {
  decision: string | null;
  owner: string | null;
  reasons: readonly string[];
  checksum: string;
}
export interface RepairPanel {
  id: string;
  updatedAt: string;
  active: boolean;
  max: number | null;
  used: number;
}

export interface ProofInputs {
  invoice: Invoice;
  siblings: readonly Invoice[];
  activity: readonly Activity[];
  verdicts: readonly Verdict[];
  panels: readonly RepairPanel[];
  bindings: ReadonlyMap<string, string>;
  inventories: ReadonlyMap<string, PanelInventory | null>;
  includeTrials: boolean;
  nameTaken: (panelId: string, canonical: string) => boolean;
  activeInvoice: boolean;
  endedCount: number;
  orderCount: number;
  corrected: boolean;
  customerId: string | undefined;
  disposition: 'KEPT_AS_HISTORY' | 'KNOWN' | 'UNKNOWN';
  productId: string | undefined;
}
const NEVER_PAID: ReadonlySet<string | null> = new Set([null, ...LEGACY_NEVER_PAID_STATUSES]);
const REMOVED = new Set(['removebyuser', 'removebyadmin', 'removedbyadmin']);
const NON_OWNERS = new Set(['extend_user_by_admin', 'extends_not_user']);
const DAY = 86_400_000;

export function prove(input: ProofInputs) {
  const { invoice, activity, verdicts } = input;
  const fail = (reason: string) => ({ kind: 'UNRESOLVED', reason }) as const;
  const canonical = canonicalLegacyUsername(invoice.username ?? '');
  const owner = invoice.owner === null ? null : legacyTelegramId(invoice.owner);
  if (
    !invoice.evidenced ||
    !isLegacyImportKey('invoice', invoice.key) ||
    !invoice.ownerPresent ||
    NEVER_PAID.has(invoice.status) ||
    owner === null ||
    canonical === null ||
    !/^[a-f0-9]{64}$/u.test(invoice.checksum)
  )
    return fail('ROW_NOT_ELIGIBLE');
  if (invoice.test === null || (invoice.test && !input.includeTrials))
    return fail('TRIAL_EXCLUDED');
  const siblings = input.siblings.filter(
    (other) =>
      other.key !== invoice.key &&
      (invoice.code === null || other.code === null || other.code === invoice.code) &&
      !NEVER_PAID.has(other.status),
  );
  const otherOwners = siblings.filter((other) => other.owner !== owner);
  const sold = invoice.soldAt?.getTime();
  const possibleReuse =
    otherOwners.length !== 0 &&
    invoice.live &&
    sold !== undefined &&
    siblings.every(
      (row) =>
        row.status !== null &&
        REMOVED.has(row.status) &&
        row.owner !== null &&
        row.soldAt !== null &&
        row.soldAt.getTime() < sold,
    );
  if (otherOwners.length > 0 && !possibleReuse) return fail('OTHER_OWNER_CLAIMS_NAME');
  // One panel account is restored for one invoice only: the newest paid claimant. An older
  // sibling (the same owner's ended or removed invoice, or a resolved reuse's previous
  // owner) is history and never a second binding of the account. Unknown times fail closed.
  if (
    siblings.some(
      (other) =>
        sold === undefined ||
        other.soldAt === null ||
        other.soldAt.getTime() > sold ||
        (other.soldAt.getTime() === sold && other.key > invoice.key),
    )
  )
    return fail('NEWER_INVOICE_CLAIMS_NAME');
  if (activity.some((line) => line.type === 'transfertouser')) return fail('TRANSFER_PRESENT');
  const priorOwners = new Set(otherOwners.map((row) => row.owner));
  if (
    activity.some(
      (line) =>
        line.owner !== owner &&
        !NON_OWNERS.has(line.type ?? '') &&
        !(possibleReuse && priorOwners.has(line.owner) && line.at !== null && line.at < sold!),
    )
  ) {
    return fail('FOREIGN_ACTIVITY');
  }
  const verdict = verdicts[0];
  const proven =
    verdict !== undefined &&
    verdicts.length === 1 &&
    ((verdict.owner === owner &&
      (verdict.decision === 'CONFIRMED_CURRENT_OWNER' || verdict.decision === 'NO_CONFLICT')) ||
      (!possibleReuse &&
        verdict.decision === 'AMBIGUOUS_OWNER' &&
        verdict.reasons.length === 1 &&
        verdict.reasons[0] === 'OWNERSHIP_USERNAME_SHARED_BY_INVOICES'));
  if (!proven && (invoice.live || verdicts.length > 0)) return fail('CONVERTER_VERDICT');

  let panel: RepairPanel | undefined;
  if (invoice.code !== null) {
    panel = input.panels.find((row) => row.active && row.id === input.bindings.get(invoice.code!));
    if (panel === undefined) return fail('PANEL_UNBOUND');
  } else {
    const active = input.panels.filter((row) => row.active);
    if (active.some((row) => input.inventories.get(row.id) == null)) return fail('PANEL_AMBIGUOUS');
    const holders = active.filter((row) => input.inventories.get(row.id)?.has(canonical));
    if (holders.length !== 1)
      return fail(holders.length === 0 ? 'NOT_ON_PANEL' : 'PANEL_AMBIGUOUS');
    panel = holders[0]!;
  }
  const inventory = input.inventories.get(panel.id);
  if (inventory == null) return fail('INVENTORY_INCOMPLETE');
  const accounts = inventory.get(canonical) ?? [];
  if (accounts.length === 0) return fail('NOT_ON_PANEL');
  if (accounts.length !== 1) return fail('CASE_COLLISION');
  const account: Account = accounts[0]!;
  if (
    account.usage === null ||
    account.usage.usedBytes < 0n ||
    (account.usage.totalBytes !== null && account.usage.totalBytes <= 0n)
  )
    return fail('USAGE_UNREADABLE');
  if (sold === undefined || !Number.isFinite(sold) || account.createdAt === null)
    return fail('TIME_EVIDENCE_MISSING');
  const last = activity.reduce(
    (max, line) => (line.owner === owner && line.at !== null ? Math.max(max, line.at) : max),
    sold,
  );
  if (sold > account.observedAt.getTime() || account.createdAt > account.observedAt.getTime()) {
    return fail('RECREATION_SUSPECTED');
  }
  if (account.createdAt < sold - DAY || account.createdAt > last + 14 * DAY)
    return fail('RECREATION_SUSPECTED');
  if (
    possibleReuse &&
    otherOwners.some((row) => account.createdAt! <= row.soldAt!.getTime() + DAY)
  ) {
    return fail('OTHER_OWNER_CLAIMS_NAME');
  }
  if (input.corrected) return fail('PREVIOUSLY_CORRECTED');
  if (input.activeInvoice) return fail('ALREADY_RESTORED');
  if (input.endedCount > 1 || input.orderCount !== input.endedCount)
    return fail('MULTIPLE_ENDED_ROWS');
  if (input.nameTaken(panel.id, canonical)) return fail('NAME_IN_USE');
  if (input.customerId === undefined) {
    return { kind: 'DEFERRED', reason: 'WAITING_FOR_CUSTOMER', panelId: panel.id, owner } as const;
  }
  if (input.disposition === 'KEPT_AS_HISTORY') return fail('KEPT_AS_HISTORY');
  if (input.productId === undefined) return fail('NO_HIDDEN_PRODUCT');
  return {
    kind: 'PROVEN',
    reason: possibleReuse ? 'REUSED_NAME_RESOLVED' : 'PROVEN',
    panel,
    account,
    owner,
    canonical,
    customerId: input.customerId,
    productId: input.productId,
    supersedeEnded: input.endedCount === 1,
  } as const;
}

export type Proven = Extract<ReturnType<typeof prove>, { kind: 'PROVEN' }>;
