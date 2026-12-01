import { describe, expect, it } from 'vitest';
import type { Account } from '../../../apps/api/src/maintenance/legacy-service-repair/panel';
import {
  prove,
  type ProofInputs,
} from '../../../apps/api/src/maintenance/legacy-service-repair/proof';

const soldAt = new Date('2026-01-01T00:00:00Z');
const owner = '7000000199';
const account: Account = {
  exact: 'Same_User',
  createdAt: soldAt.getTime(),
  observedAt: soldAt,
  state: 'active',
  usage: { usedBytes: 1n, totalBytes: 100n, expiresAt: null },
  subscriptionUrl: null,
};
const panel = { id: 'panel-a', updatedAt: soldAt.toISOString(), active: true, max: 100, used: 0 };
const normal: ProofInputs = {
  invoice: {
    key: 'abcd0001',
    revision: 1,
    checksum: 'a'.repeat(64),
    evidenced: true,
    status: 'active',
    test: false,
    live: true,
    ownerPresent: true,
    owner,
    username: 'Same_User',
    code: 'rp1',
    soldAt,
    shape: 'shape',
  },
  siblings: [],
  activity: [],
  verdicts: [{ decision: 'NO_CONFLICT', owner, reasons: [], checksum: 'b' }],
  panels: [panel],
  bindings: new Map([['rp1', panel.id]]),
  inventories: new Map([[panel.id, new Map([['same_user', [account]]])]]),
  includeTrials: false,
  nameTaken: () => false,
  activeInvoice: false,
  endedCount: 0,
  orderCount: 0,
  corrected: false,
  customerId: 'owner-customer',
  disposition: 'KNOWN',
  productId: 'product',
};

describe('standalone repair proof', () => {
  it('uses the owner named by the invoice', () => {
    expect(prove(normal)).toMatchObject({ kind: 'PROVEN', owner, customerId: 'owner-customer' });
  });

  it.each<{
    label: string;
    changed: Partial<ProofInputs>;
  }>([
    { label: 'ROW_NOT_ELIGIBLE', changed: { invoice: { ...normal.invoice, ownerPresent: false } } },
    { label: 'TRIAL_EXCLUDED', changed: { invoice: { ...normal.invoice, test: true } } },
    {
      label: 'OTHER_OWNER_CLAIMS_NAME',
      changed: { siblings: [{ ...normal.invoice, key: 'abcd0002', owner: '7000000123' }] },
    },
    {
      label: 'NEWER_INVOICE_CLAIMS_NAME',
      changed: {
        siblings: [
          {
            ...normal.invoice,
            key: 'abcd0003',
            status: 'active',
            soldAt: new Date((normal.invoice.soldAt?.getTime() ?? 0) + 86_400_000),
          },
        ],
      },
    },
    {
      label: 'TRANSFER_PRESENT',
      changed: { activity: [{ owner, type: 'transfertouser', at: null, checksum: 'c' }] },
    },
    {
      label: 'FOREIGN_ACTIVITY',
      changed: {
        activity: [{ owner: '7000000123', type: 'extend_user', at: null, checksum: 'c' }],
      },
    },
    { label: 'CONVERTER_VERDICT', changed: { verdicts: [] } },
    { label: 'PANEL_UNBOUND', changed: { bindings: new Map() } },
    { label: 'INVENTORY_INCOMPLETE', changed: { inventories: new Map() } },
    { label: 'NOT_ON_PANEL', changed: { inventories: new Map([[panel.id, new Map()]]) } },
    {
      label: 'CASE_COLLISION',
      changed: {
        inventories: new Map([
          [panel.id, new Map([['same_user', [account, { ...account, exact: 'same_user' }]]])],
        ]),
      },
    },
    {
      label: 'USAGE_UNREADABLE',
      changed: {
        inventories: new Map([[panel.id, new Map([['same_user', [{ ...account, usage: null }]]])]]),
      },
    },
    { label: 'TIME_EVIDENCE_MISSING', changed: { invoice: { ...normal.invoice, soldAt: null } } },
    {
      label: 'RECREATION_SUSPECTED',
      changed: { invoice: { ...normal.invoice, soldAt: new Date('2025-01-01T00:00:00Z') } },
    },
    { label: 'NAME_IN_USE', changed: { nameTaken: () => true } },
    { label: 'PREVIOUSLY_CORRECTED', changed: { corrected: true } },
    { label: 'MULTIPLE_ENDED_ROWS', changed: { endedCount: 2, orderCount: 2 } },
    { label: 'ALREADY_RESTORED', changed: { activeInvoice: true } },
    { label: 'WAITING_FOR_CUSTOMER', changed: { customerId: undefined } },
    { label: 'KEPT_AS_HISTORY', changed: { disposition: 'KEPT_AS_HISTORY' } },
    { label: 'NO_HIDDEN_PRODUCT', changed: { productId: undefined } },
  ])('refuses $label', ({ label, changed }) => {
    expect(prove({ ...normal, ...changed })).toMatchObject({ reason: label });
  });

  it('requires both timing AND a proven owner for username reuse', () => {
    const sibling = {
      ...normal.invoice,
      key: 'abcd0002',
      owner: '7000000123',
      soldAt: new Date('2025-12-01T00:00:00Z'),
      live: false,
      status: 'removebyadmin',
    };
    const reused = { ...normal, siblings: [sibling] };
    expect(prove(reused)).toMatchObject({ reason: 'REUSED_NAME_RESOLVED', owner });
    expect(
      prove({
        ...reused,
        verdicts: [
          {
            decision: 'AMBIGUOUS_OWNER',
            owner: null,
            reasons: ['OWNERSHIP_USERNAME_SHARED_BY_INVOICES'],
            checksum: 'b',
          },
        ],
      }),
    ).toMatchObject({
      reason: 'CONVERTER_VERDICT',
    });
  });
});
