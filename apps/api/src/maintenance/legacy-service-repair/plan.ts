import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { TenantContext } from '@nexa/contracts';
import type { Container } from '../../container.js';
import { withDatabaseScope } from '../../infrastructure/persistence/database-scope.js';
import type { Executor } from '../../infrastructure/persistence/database.js';
import { adoptedServiceState } from '../../modules/commerce/legacy-adoption/application/legacy-adoption.service.js';
import {
  emptyPanelRequestCounts,
  readPanelNames,
  type NeededNames,
  type PanelRequestCounts,
  type TargetedInventory,
} from './panel.js';
import { loadEvidence, type Evidence, type ExtractDecisions } from './evidence.js';
import { prove, type Invoice, type ProofInputs, type Proven } from './proof.js';
import { canonicalLegacyUsername } from '../../modules/platform/legacy-import/application/legacy-service-matching.js';
import { sha256 } from './report.js';
import type { RepairArgs } from './args.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const item = z
  .object({
    key: z.string(),
    canonical: z.string(),
    panelId: z.uuid(),
    customerId: z.uuid(),
    digest: sha,
    beforeServices: z.record(z.uuid(), sha),
    row: z
      .object({
        customerId: z.uuid(),
        panelId: z.uuid(),
        productId: z.uuid(),
        username: z.string(),
        orderOrigin: z.literal('LEGACY_ADOPTION'),
        orderTotal: z.literal('0'),
        sourceRef: z.string(),
        state: z.string(),
        soldAt: z.iso.datetime(),
        expiresAt: z.iso.datetime().nullable(),
        usedBytes: z.string(),
        totalBytes: z.string().nullable(),
        subscriptionUrlSha256: sha.nullable(),
        deliveryState: z.literal('DELIVERED'),
        isTest: z.boolean(),
        supersedeEnded: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const planSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    importId: z.uuid(),
    BUILD_VERSION: z.string(),
    includeTrials: z.boolean(),
    trialReason: z.string().nullable(),
    extractSha256: sha.nullable(),
    items: z.array(item),
    capacity: z.array(
      z.object({
        panelId: z.uuid(),
        used: z.number(),
        max: z.number().nullable(),
        proposed: z.number(),
      }),
    ),
  })
  .strict()
  .refine((value) => value.items.length === new Set(value.items.map((row) => row.key)).size);
export type Plan = z.infer<typeof planSchema>;
export type PlanItem = z.infer<typeof item>;

export function digestProof(inputs: ProofInputs, proof: Proven): string {
  const { invoice, activity, verdicts } = inputs;
  return sha256(
    JSON.stringify([
      invoice.key,
      invoice.revision,
      invoice.checksum,
      invoice.owner,
      invoice.test,
      invoice.soldAt,
      proof.panel.id,
      proof.panel.updatedAt,
      proof.account.exact,
      proof.account.createdAt,
      proof.account.state,
      proof.account.subscriptionUrl,
      proof.customerId,
      proof.productId,
      proof.supersedeEnded,
      inputs.disposition,
      inputs.siblings.map((row) => [row.key, row.revision, row.checksum]),
      activity.map((row) => row.checksum).sort(),
      verdicts.map((row) => row.checksum).sort(),
    ]),
  );
}

export async function readonly<T>(
  container: Container,
  scope: TenantContext,
  read: (tx: Executor) => Promise<T>,
): Promise<T> {
  return withDatabaseScope(scope, () =>
    container.database.db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`);
      return read(tx);
    }),
  );
}

/** The lowercased usernames of every archived invoice: the names this run may ask about. */
export function namesOf(evidence: Evidence): string[] {
  return [...evidence.invoices.values()].flatMap((invoice) =>
    invoice.username === null ? [] : [invoice.username.toLowerCase()],
  );
}

/**
 * Which of `names` are already provider usernames: a live RickPanel/Marzban service in ANY
 * tenant (kept as the bare name: the product's host-alias rule, `ambiguousRickpanelUsername`)
 * or a reservation in a namespace (kept as `[namespace, name]`). Asked through the
 * existence-only 0356 function in the caller's own tenant-scoped transaction, so the tool
 * crosses no tenant boundary itself (ADR-0037) and learns nothing about names it did not
 * already hold. The names travel as one JSON parameter: a run can ask about 130,000.
 */
export async function takenNames(tx: Executor, names: Iterable<string>): Promise<Set<string>> {
  const asked = [...new Set(names)];
  if (asked.length === 0) return new Set();
  const { rows } = await tx.execute<{ canonical: string; namespace_key: string | null }>(sql`
    SELECT canonical, namespace_key FROM public.nexa_provider_usernames_in_use(
      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(asked)}::jsonb)))`);
  return new Set(
    rows.map((row) =>
      row.namespace_key === null
        ? row.canonical
        : JSON.stringify([row.namespace_key, row.canonical]),
    ),
  );
}

/**
 * The targeted read. For each invoice, the unchanged proof is first run with every panel unread:
 * an invoice the proof settles before the panel step (ineligible, trial, transfer, other owner,
 * converter verdict, unbound panel, ...) needs no panel request at all. Every other invoice's
 * canonical name is read on the panels the proof would consult, under every exact spelling Nexa
 * knows (archive, any revision; this tenant's services, any state; the lowercase name itself),
 * one `GET api/user/<spelling>` each. Nothing else is ever sent (`panel.ts`).
 */
export async function readNeeded(
  container: Container,
  scope: TenantContext,
  evidence: Evidence,
  invoices: Iterable<Invoice>,
  includeTrials: boolean,
  taken: ReadonlySet<string>,
  counts: PanelRequestCounts,
  panelFilter?: string,
): Promise<ReadonlyMap<string, TargetedInventory | null>> {
  const unread = new Map<string, TargetedInventory | null>(
    evidence.panels.filter((panel) => panel.active).map((panel) => [panel.id, null]),
  );
  const needed = new Map<string, Set<string>>();
  for (const invoice of invoices) {
    const probe = evidence.inputs(invoice, unread, includeTrials, taken);
    const outcome = prove(probe);
    if (
      outcome.kind !== 'UNRESOLVED' ||
      (outcome.reason !== 'INVENTORY_INCOMPLETE' && outcome.reason !== 'PANEL_AMBIGUOUS')
    )
      continue;
    const name = canonicalLegacyUsername(invoice.username ?? '');
    if (name === null) continue;
    const bound = invoice.code === null ? undefined : probe.bindings.get(invoice.code);
    const panels =
      bound === undefined ? evidence.panels.filter((p) => p.active).map((p) => p.id) : [bound];
    for (const panelId of panels) {
      if (panelFilter !== undefined && bound !== undefined && panelId !== panelFilter) continue;
      const names = needed.get(panelId) ?? new Set<string>();
      names.add(name);
      needed.set(panelId, names);
    }
  }
  const all = [...new Set([...needed.values()].flatMap((names) => [...names]))].sort();
  const spellings = await readonly(container, scope, (tx) => knownSpellings(tx, scope, all));
  const reads = new Map<string, TargetedInventory | null>();
  for (const panel of evidence.panels) {
    if (!panel.active) continue;
    const names = needed.get(panel.id);
    if (names === undefined || names.size === 0) {
      reads.set(panel.id, { accounts: new Map(), queried: new Set() });
      continue;
    }
    const request: NeededNames = new Map(
      [...names].sort().map((name) => [name, spellings.get(name) ?? new Set<string>()]),
    );
    reads.set(panel.id, await readPanelNames(container, scope, panel.id, request, counts));
  }
  return reads;
}

/** Canonical name → every exact spelling Nexa holds for it (only spellings that fold to it). */
export async function knownSpellings(
  tx: Executor,
  scope: TenantContext,
  names: readonly string[],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const result = new Map<string, Set<string>>();
  for (let offset = 0; offset < names.length; offset += 5000) {
    const asked = names.slice(offset, offset + 5000);
    const { rows } = await tx.execute<{ exact: string }>(sql`
      WITH asked AS (SELECT jsonb_array_elements_text(${JSON.stringify(asked)}::jsonb) AS name)
      SELECT DISTINCT a.username AS exact FROM legacy_invoice_archive a JOIN asked ON lower(a.username) = asked.name
       WHERE a.tenant_id = ${scope.tenantId} AND a.username IS NOT NULL
      UNION
      SELECT DISTINCT s.provider_username FROM services s JOIN asked ON lower(s.provider_username) = asked.name
       WHERE s.tenant_id = ${scope.tenantId} AND s.provider_username IS NOT NULL
    `);
    for (const { exact } of rows) {
      const canonical = canonicalLegacyUsername(exact);
      if (canonical === null || !asked.includes(canonical)) continue;
      const set = result.get(canonical) ?? new Set<string>();
      set.add(exact);
      result.set(canonical, set);
    }
  }
  return result;
}

export async function serviceSnapshot(tx: Executor, scope: TenantContext, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, Record<string, string>>();
  const { rows } = await tx.execute<{ id: string; customer_id: string; row_value: string }>(sql`
    SELECT id, customer_id, to_jsonb(s)::text AS row_value FROM services s
      WHERE tenant_id = ${scope.tenantId} AND customer_id = ANY(${`{${ids.join(',')}}`}::uuid[])
    ORDER BY id
  `);
  const result = new Map<string, Record<string, string>>();
  for (const row of rows) {
    const snapshot = result.get(row.customer_id) ?? {};
    snapshot[row.id] = sha256(row.row_value);
    result.set(row.customer_id, snapshot);
  }
  return result;
}

export async function generatePlan(
  container: Container,
  scope: TenantContext,
  args: RepairArgs,
  buildVersion: string,
  extractSha256: string | null,
  extracted?: ExtractDecisions,
  counts: PanelRequestCounts = emptyPanelRequestCounts(),
) {
  const evidence = await readonly(container, scope, (tx) =>
    loadEvidence(tx, scope, container.clock.now(), extracted),
  );
  const taken = await readonly(container, scope, (tx) => takenNames(tx, namesOf(evidence)));
  const selected = [...evidence.invoices.values()].filter(
    (invoice) =>
      (args.filters.invoiceKeys.length === 0 || args.filters.invoiceKeys.includes(invoice.key)) &&
      (args.filters.telegramIds.length === 0 ||
        args.filters.telegramIds.includes(invoice.owner ?? '')),
  );
  const inventories = await readNeeded(
    container,
    scope,
    evidence,
    selected,
    args.includeTrials,
    taken,
    counts,
    args.filters.panelId,
  );
  const items: PlanItem[] = [];
  const classified: { key: string; outcome: string; telegramId?: string; panelId?: string }[] = [];
  const plannedNames = new Set<string>();
  const proposed = new Map<string, number>();
  for (const invoice of selected) {
    const inputs = evidence.inputs(invoice, inventories, args.includeTrials, taken);
    const proof = prove(inputs);
    const panelId =
      proof.kind === 'PROVEN'
        ? proof.panel.id
        : proof.kind === 'DEFERRED'
          ? proof.panelId
          : undefined;
    if (args.filters.panelId !== undefined && panelId !== args.filters.panelId) continue;
    if (proof.kind !== 'PROVEN') {
      classified.push({
        key: invoice.key,
        outcome: proof.reason,
        ...(proof.kind === 'DEFERRED'
          ? {
              telegramId: proof.owner,
              panelId: proof.panelId,
              digest: sha256(
                JSON.stringify([
                  invoice.key,
                  invoice.revision,
                  invoice.checksum,
                  proof.owner,
                  proof.panelId,
                  inputs.activity.map((row) => row.checksum),
                  inputs.verdicts.map((row) => row.checksum),
                ]),
              ),
            }
          : {}),
      });
      continue;
    }
    const identity = JSON.stringify([proof.panel.id, proof.canonical]);
    if (plannedNames.has(identity)) {
      classified.push({ key: invoice.key, outcome: 'DUPLICATE_PLANNED_ACCOUNT' });
      continue;
    }
    plannedNames.add(identity);
    const { account } = proof;
    items.push({
      key: invoice.key,
      canonical: proof.canonical,
      panelId: proof.panel.id,
      customerId: proof.customerId,
      digest: digestProof(inputs, proof),
      beforeServices: {},
      row: {
        customerId: proof.customerId,
        panelId: proof.panel.id,
        productId: proof.productId,
        username: account.exact,
        orderOrigin: 'LEGACY_ADOPTION',
        orderTotal: '0',
        sourceRef: `invoice:${invoice.key}`,
        state: adoptedServiceState(account.state),
        soldAt: invoice.soldAt!.toISOString(),
        expiresAt: account.usage!.expiresAt?.toISOString() ?? null,
        usedBytes: String(account.usage!.usedBytes),
        totalBytes: account.usage!.totalBytes?.toString() ?? null,
        subscriptionUrlSha256:
          account.subscriptionUrl === null ? null : sha256(account.subscriptionUrl),
        deliveryState: 'DELIVERED',
        isTest: invoice.test === true,
        supersedeEnded: proof.supersedeEnded,
      },
    });
    proposed.set(proof.panel.id, (proposed.get(proof.panel.id) ?? 0) + 1);
    classified.push({ key: invoice.key, outcome: proof.reason });
  }
  const snapshots = await readonly(container, scope, async (tx) => {
    const snapshots = new Map<string, Record<string, string>>();
    const ids = [...new Set(items.map((entry) => entry.customerId))];
    for (let offset = 0; offset < ids.length; offset += 2000) {
      for (const [id, snapshot] of await serviceSnapshot(
        tx,
        scope,
        ids.slice(offset, offset + 2000),
      )) {
        snapshots.set(id, snapshot);
      }
    }
    return snapshots;
  });
  const plan: Plan = {
    version: 1,
    tenantId: scope.tenantId,
    importId: evidence.importId,
    BUILD_VERSION: buildVersion,
    includeTrials: args.includeTrials,
    trialReason: args.trialReason,
    extractSha256,
    items: items.map((entry) => ({
      ...entry,
      beforeServices: snapshots.get(entry.customerId) ?? {},
    })),
    capacity: evidence.panels.map((panel) => ({
      panelId: panel.id,
      used: panel.used,
      max: panel.max,
      proposed: proposed.get(panel.id) ?? 0,
    })),
  };
  return { plan, classified };
}
