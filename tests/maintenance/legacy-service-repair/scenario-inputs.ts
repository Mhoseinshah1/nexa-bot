import { createHash } from 'node:crypto';
import { canonicalLegacyUsername } from '../../../apps/api/src/modules/platform/legacy-import/application/legacy-service-matching';
import type {
  Account,
  PanelInventory,
} from '../../../apps/api/src/maintenance/legacy-service-repair/panel';
import type {
  Activity,
  Invoice,
  ProofInputs,
  Verdict,
} from '../../../apps/api/src/maintenance/legacy-service-repair/proof';

/** The shape of `tests/fixtures/mirza-scenarios/sNN.json` (plan v3 §10.1). */
export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly observed_at: string;
  readonly mirza: {
    readonly users: readonly string[];
    readonly invoices: readonly {
      key: string;
      owner: string;
      username: string;
      status: string;
      sold_at: number;
      code_panel: string | null;
      is_test: boolean;
    }[];
    readonly service_operations: readonly {
      id: number;
      owner: string;
      username: string;
      type: string;
      at: number;
      value: string;
    }[];
  };
  readonly panel: {
    readonly panels: readonly string[];
    readonly bindings: Readonly<Record<string, string>>;
    readonly accounts: readonly {
      panel: string;
      username: string;
      state: string;
      created_at: string | null;
      used_bytes: string | null;
      limit_bytes: string | null;
      expires_at: string;
      subscription_url: string;
    }[];
  };
  readonly nexa: {
    readonly customers: readonly string[];
    readonly taken: readonly (readonly [string, string])[];
    readonly restored: readonly string[];
    readonly corrected: readonly string[];
    readonly ended_rows: Readonly<Record<string, number>>;
    readonly kept_as_history: readonly string[];
    readonly no_product: readonly string[];
    readonly incomplete_panels: readonly string[];
    readonly include_trials: boolean;
  };
  readonly expected: {
    readonly converter: Record<
      string,
      { decision: string; owner: string | null; reasons: string[] }
    > | null;
    readonly repair: Record<
      string,
      {
        kind: 'PROVEN' | 'UNRESOLVED' | 'DEFERRED';
        reason: string;
        owner?: string;
        panel?: string;
        provider_username?: string;
        supersede_ended?: boolean;
      }
    >;
    readonly visible: Record<string, string[]>;
    readonly verdicts_override?: Record<
      string,
      { decision: string; owner: string | null; reasons: string[] }[]
    >;
  };
}

const LIVE = new Set(['active', 'disabled', 'disabledn', 'disablebyadmin', 'end_of_volume']);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

export function customerIdFor(telegramId: string): string {
  return `customer-${telegramId}`;
}

/** The evidence the repair reads, built from the authored source rows (no system output). */
export function proofInputs(scenario: Scenario, key: string): ProofInputs {
  const invoices: Invoice[] = scenario.mirza.invoices.map((row) => ({
    key: row.key,
    revision: 1,
    checksum: sha(`${scenario.id}:${row.key}`),
    evidenced: true,
    status: row.status,
    test: row.is_test,
    live: LIVE.has(row.status),
    ownerPresent: scenario.mirza.users.includes(row.owner),
    owner: row.owner,
    username: row.username,
    code: row.code_panel,
    soldAt: new Date(row.sold_at * 1000),
    shape: 'synthetic-shape',
  }));
  const invoice = invoices.find((row) => row.key === key);
  if (invoice === undefined) throw new Error(`${scenario.id}: no invoice ${key}`);
  const canonical = canonicalLegacyUsername(invoice.username ?? '');
  const siblings = invoices.filter(
    (row) => canonical !== null && canonicalLegacyUsername(row.username ?? '') === canonical,
  );
  const activity: Activity[] = scenario.mirza.service_operations
    .filter((row) => canonical !== null && canonicalLegacyUsername(row.username) === canonical)
    .map((row) => ({
      owner: row.owner,
      type: row.type,
      at: row.at * 1000,
      checksum: sha(String(row.id)),
    }));
  const authored =
    scenario.expected.verdicts_override?.[key] ??
    (scenario.expected.converter?.[key] === undefined ? [] : [scenario.expected.converter[key]!]);
  const verdicts: Verdict[] = authored.map((row) => ({
    decision: row.decision,
    owner: row.owner,
    reasons: row.reasons,
    checksum: sha(JSON.stringify(row)),
  }));
  const observedAt = new Date(scenario.observed_at);
  const inventories = new Map<string, PanelInventory | null>();
  for (const panel of scenario.panel.panels) {
    if (scenario.nexa.incomplete_panels.includes(panel)) {
      inventories.set(panel, null);
      continue;
    }
    const accounts = new Map<string, Account[]>();
    for (const row of scenario.panel.accounts.filter((account) => account.panel === panel)) {
      const account = {
        exact: row.username,
        observedAt,
        state: row.state,
        usage:
          row.used_bytes === null
            ? null
            : {
                usedBytes: BigInt(row.used_bytes),
                totalBytes: row.limit_bytes === null ? null : BigInt(row.limit_bytes),
                expiresAt: new Date(row.expires_at),
              },
        createdAt: row.created_at === null ? null : Date.parse(row.created_at),
        subscriptionUrl: row.subscription_url,
      } as unknown as Account;
      const name = row.username.toLowerCase();
      accounts.set(name, [...(accounts.get(name) ?? []), account]);
    }
    inventories.set(panel, accounts);
  }
  return {
    invoice,
    siblings,
    activity,
    verdicts,
    panels: scenario.panel.panels.map((id) => ({
      id,
      updatedAt: 'fixture',
      active: true,
      max: null,
      used: 0,
    })),
    bindings: new Map(Object.entries(scenario.panel.bindings)),
    inventories,
    includeTrials: scenario.nexa.include_trials,
    nameTaken: (panelId, name) =>
      scenario.nexa.taken.some(([panel, taken]) => panel === panelId && taken === name),
    activeInvoice: scenario.nexa.restored.includes(key),
    endedCount: scenario.nexa.ended_rows[key] ?? 0,
    orderCount: scenario.nexa.ended_rows[key] ?? 0,
    corrected: scenario.nexa.corrected.includes(key),
    customerId: scenario.nexa.customers.includes(invoice.owner ?? '')
      ? customerIdFor(invoice.owner!)
      : undefined,
    disposition: scenario.nexa.kept_as_history.includes(key) ? 'KEPT_AS_HISTORY' : 'KNOWN',
    productId: scenario.nexa.no_product.includes(key) ? undefined : 'product-synthetic',
  };
}
