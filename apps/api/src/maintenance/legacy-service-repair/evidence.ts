import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { SERVICE_CAPACITY_STATES, type TenantContext } from '@nexa/contracts';
import type { Executor } from '../../infrastructure/persistence/database.js';
import { legacyShapeKey } from '../../modules/commerce/catalog/application/legacy-shape.js';
import { canonicalLegacyUsername } from '../../modules/platform/legacy-import/application/legacy-service-matching.js';
import { namespaceKeyFor } from '../../modules/commerce/provisioning/application/username-allocator.js';
import type { Activity, Invoice, ProofInputs, RepairPanel, Verdict } from './proof.js';
import { inventoryFor, type PanelInventory, type TargetedInventory } from './panel.js';
import { sha256 } from './report.js';

const TYPES = ['service_operation', 'service_cancellation_request', 'service_ownership'] as const;
type HistoryType = (typeof TYPES)[number];
const counts = z.array(z.object({ code: z.string(), count: z.number().int().nonnegative() }));
const boundPanels = z.array(z.object({ codePanel: z.string().min(1), panelId: z.uuid() }));
const PAGE = 2000;
const mapPush = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const values = map.get(key) ?? [];
  values.push(value);
  map.set(key, values);
};

type ImportEvidence = {
  id: string;
  verify_report: { recordCounts?: unknown } | null;
  apply_report: { history?: unknown } | null;
  dry_run_report: { cutover?: { invoiceArchiveFingerprint?: unknown } } | null;
  panel_bindings: unknown;
};

type ArchiveRow = Omit<Invoice, 'shape' | 'soldAt'> & {
  raw: Record<string, string | null>;
  soldAt: string | null;
};
type HistoryRow = {
  id: string;
  record_type: HistoryType;
  value: Record<string, unknown>;
  activity_at: string | null;
};
type Panel = RepairPanel & { baseUrl: string; namespace: string };
export const extractSchema = z
  .object({
    tenantId: z.uuid(),
    importId: z.uuid(),
    candidates: z.array(
      z
        .object({
          invoiceKey: z.string(),
          invoiceChecksum: z.string().regex(/^[a-f0-9]{64}$/u),
          reviewState: z.enum([
            'KEPT_AS_HISTORY',
            'OPEN',
            'ACKNOWLEDGED',
            'ADOPT_APPROVED',
            'ADOPTING',
            'ADOPTED',
          ]),
        })
        .strict(),
    ),
  })
  .strict();
export type ExtractDecisions = z.infer<typeof extractSchema>;

async function importEvidence(tx: Executor, scope: TenantContext): Promise<ImportEvidence> {
  const rows = await tx.execute<ImportEvidence>(sql`
    SELECT id, verify_report, apply_report, dry_run_report, panel_bindings FROM legacy_nxpkg_imports
    WHERE tenant_id = ${scope.tenantId} AND status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY')
      AND finished_at IS NOT NULL AND COALESCE(verify_report->>'synthetic', 'true') IN ('true','false')
  `);
  if (rows.rows.length !== 1) throw new Error('INCOMPLETE_EVIDENCE');
  return rows.rows[0]!;
}

export async function interlocks(
  tx: Executor,
  scope: TenantContext,
  repairRun?: string,
): Promise<void> {
  const { rows } = await tx.execute<{ blocked: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM legacy_nxpkg_imports WHERE tenant_id = ${scope.tenantId}
       AND status NOT IN ('COMPLETED','COMPLETED_WITH_DISCREPANCY','ADOPT_DONE',
                         'FAILED','CANCELLED','VERIFY_FAILED','DRY_RUN_FAILED','ADOPT_FAILED')
    ) OR EXISTS (
      SELECT 1 FROM legacy_compaction_runs WHERE tenant_id = ${scope.tenantId}
       AND state NOT IN ('COMPLETED','FAILED')
    ) OR EXISTS (
      SELECT 1 FROM legacy_import_runs WHERE tenant_id = ${scope.tenantId} AND status = 'RUNNING'
       AND id IS DISTINCT FROM ${repairRun ?? null}::uuid
    ) AS blocked
  `);
  if (rows[0]?.blocked !== false) throw new Error('REPAIR_INTERLOCK');
}

export async function panelRows(tx: Executor, scope: TenantContext, at: Date): Promise<Panel[]> {
  const { rows } = await tx.execute<Omit<Panel, 'namespace'>>(sql`
    SELECT p.id, p.base_url AS "baseUrl", p.updated_at::text AS "updatedAt",
           (p.status = 'ACTIVE' AND p.archived_at IS NULL) AS active, p.max_services AS max,
           (SELECT count(*)::int FROM services s WHERE s.tenant_id = p.tenant_id
              AND s.panel_id = p.id AND s.state IN (${sql.join(
                SERVICE_CAPACITY_STATES.map((state) => sql`${state}`),
                sql`, `,
              )}))
           + (SELECT count(*)::int FROM panel_capacity_reservations r
              WHERE r.tenant_id = p.tenant_id AND r.panel_id = p.id AND r.expires_at > ${at}) AS used
      FROM panels p WHERE p.tenant_id = ${scope.tenantId} AND p.provider_type = 'rickpanel'
      ORDER BY p.id
  `);
  return rows.map((row) => ({ ...row, namespace: namespaceKeyFor('rickpanel', row.baseUrl) }));
}

async function completeness(
  tx: Executor,
  scope: TenantContext,
  imported: ImportEvidence,
): Promise<void> {
  const source = z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .safeParse(imported.dry_run_report?.cutover?.invoiceArchiveFingerprint);
  if (!source.success) throw new Error('INCOMPLETE_EVIDENCE');
  const archive = await tx.execute<{ count: number; source_matches: boolean }>(sql`
    SELECT count(*)::int AS count, COALESCE(bool_and(read_set_fingerprint = ${source.data}), true) AS source_matches
    FROM (
      SELECT DISTINCT ON (invoice_key) read_set_fingerprint
      FROM legacy_invoice_archive WHERE tenant_id = ${scope.tenantId}
      ORDER BY invoice_key, revision DESC
    ) latest
  `);
  const observed = await tx.execute<{ record_type: string; count: number }>(sql`
    SELECT record_type, count(*)::int AS count FROM legacy_history_records
    WHERE tenant_id = ${scope.tenantId} AND nxpkg_import_id = ${imported.id}
      AND record_type IN ('service_operation', 'service_cancellation_request', 'service_ownership')
    GROUP BY record_type
  `);
  const verified = counts.parse(imported.verify_report?.recordCounts);
  const archives = verified.filter((row) => row.code === 'invoice');
  const history = counts.parse(imported.apply_report?.history);
  if (
    archives.length !== 1 ||
    archive.rows[0]?.source_matches !== true ||
    archive.rows[0]?.count !== archives[0]?.count ||
    !TYPES.every((type) => {
      const expected = history.filter((row) => row.code === type);
      return (
        expected.length < 2 &&
        (expected[0]?.count ?? 0) ===
          (observed.rows.find((row) => row.record_type === type)?.count ?? 0)
      );
    })
  )
    throw new Error('INCOMPLETE_EVIDENCE');
}

export async function loadEvidence(
  tx: Executor,
  scope: TenantContext,
  at: Date,
  extracted?: ExtractDecisions,
  one?: { key: string; canonical: string },
) {
  const imported = await importEvidence(tx, scope);
  await completeness(tx, scope, imported);
  const panels = await panelRows(tx, scope, at);
  const parsed = boundPanels.parse(imported.panel_bindings);
  const bindings = new Map(parsed.map((row) => [row.codePanel, row.panelId]));
  if (
    bindings.size !== parsed.length ||
    parsed.some((row) => !panels.some((p) => p.id === row.panelId)) ||
    (extracted !== undefined &&
      (extracted.tenantId !== scope.tenantId || extracted.importId !== imported.id))
  ) {
    throw new Error('INCOMPLETE_EVIDENCE');
  }

  const invoices = new Map<string, Invoice>();
  const byUsername = new Map<string, Invoice[]>();
  const cursor: { value: string | null } = { value: null };
  for (;;) {
    const page: { rows: ArchiveRow[] } = await tx.execute<ArchiveRow>(sql`
      SELECT DISTINCT ON (a.invoice_key) a.invoice_key AS key, a.revision,
        a.row_checksum AS checksum, a.key_shape_evidenced AS evidenced, a.status, a.is_test AS test,
        a.live, a.owner_present AS "ownerPresent", a.legacy_user_id AS owner, a.username, a.panel_code AS code,
        a.sold_at AS "soldAt", a.raw_row AS raw
      FROM legacy_invoice_archive a WHERE a.tenant_id = ${scope.tenantId}
        AND (${cursor.value}::text IS NULL OR a.invoice_key > ${cursor.value})
        ${one === undefined ? sql`` : sql`AND (a.invoice_key = ${one.key} OR lower(a.username) = ${one.canonical})`}
        AND NOT EXISTS (SELECT 1 FROM legacy_invoice_archive newer WHERE newer.tenant_id = a.tenant_id
          AND newer.invoice_key = a.invoice_key AND newer.revision > a.revision)
      ORDER BY a.invoice_key, a.revision DESC LIMIT ${PAGE}
    `);
    for (const { raw, soldAt, ...row } of page.rows) {
      const shape = legacyShapeKey({
        codePanel: row.code,
        volume: raw['Volume'] ?? null,
        serviceTime: raw['Service_time'] ?? null,
        timeUnit: raw['time_unit'] ?? null,
        isCustom: raw['is_custom'] ?? null,
      });
      const invoice = {
        ...row,
        soldAt: soldAt === null ? null : new Date(soldAt),
        shape: shape.ok ? shape.key : null,
      };
      invoices.set(invoice.key, invoice);
      const name = canonicalLegacyUsername(invoice.username ?? '');
      if (name !== null) mapPush(byUsername, name, invoice);
    }
    if (page.rows.length < PAGE) break;
    cursor.value = page.rows.at(-1)!.key;
  }

  const activity = new Map<string, Activity[]>();
  const verdicts = new Map<string, Verdict[]>();
  cursor.value = null;
  for (;;) {
    const page: { rows: HistoryRow[] } = await tx.execute<HistoryRow>(sql`
      SELECT id, record_type, payload AS value,
        CASE WHEN payload#>>'{time,time_zone}' = 'Asia/Tehran'
          AND payload#>>'{time,parse_note}' = 'OK'
          AND payload#>>'{time,local}' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}$'
        THEN extract(epoch FROM ((payload#>>'{time,local}')::timestamp AT TIME ZONE 'Asia/Tehran')) * 1000
        END AS activity_at
      FROM legacy_history_records WHERE tenant_id = ${scope.tenantId} AND nxpkg_import_id = ${imported.id}
        AND record_type IN ('service_operation', 'service_cancellation_request', 'service_ownership')
        AND (${cursor.value}::uuid IS NULL OR id > ${cursor.value}::uuid)
        ${
          one === undefined
            ? sql``
            : sql`AND ((record_type = 'service_ownership' AND payload->>'invoice_key' = ${one.key})
          OR (record_type <> 'service_ownership' AND lower(payload->>'panel_account_username') = ${one.canonical}))`
        }
      ORDER BY id LIMIT ${PAGE}
    `);
    for (const row of page.rows) {
      const value = row.value;
      const string = (field: unknown) => (typeof field === 'string' ? field : null);
      const checksum = sha256(JSON.stringify(value));
      if (row.record_type === 'service_ownership') {
        const key = string(value['invoice_key']);
        const reasons = value['reason_codes'];
        if (key !== null)
          mapPush(verdicts, key, {
            decision:
              Array.isArray(reasons) && reasons.every((v) => typeof v === 'string')
                ? string(value['ownership_decision'])
                : null,
            owner: string(value['final_owner_telegram_user_id']),
            reasons: Array.isArray(reasons) ? reasons : [],
            checksum,
          });
      } else {
        const name = canonicalLegacyUsername(string(value['panel_account_username']) ?? '');
        if (name !== null)
          mapPush(activity, name, {
            owner: string((value['owner'] as { raw?: unknown } | null)?.raw),
            type: string((value['operation_type'] as { raw?: unknown } | null)?.raw),
            at: row.activity_at === null ? null : Number(row.activity_at),
            checksum,
          });
      }
    }
    if (page.rows.length < PAGE) break;
    cursor.value = page.rows.at(-1)!.id;
  }

  const customers = new Map(
    (
      await tx.execute<{ telegram: string; id: string }>(sql`
    SELECT telegram_user_id AS telegram, id FROM customers WHERE tenant_id = ${scope.tenantId}
    ${one === undefined ? sql`` : sql`AND telegram_user_id = ${invoices.get(one.key)?.owner ?? ''}`}
  `)
    ).rows.map((row) => [row.telegram, row.id]),
  );
  const shapes = new Map(
    (
      await tx.execute<{ shape_key: string; product_id: string }>(sql`
    SELECT shape_key, product_id FROM legacy_product_shapes WHERE tenant_id = ${scope.tenantId}
  `)
    ).rows.map((row) => [row.shape_key, row.product_id]),
  );
  const dispositions = new Map<string, 'KEPT_AS_HISTORY' | 'KNOWN'>();
  for (const row of extracted?.candidates ?? []) {
    if (dispositions.has(row.invoiceKey)) throw new Error('INCOMPLETE_EVIDENCE');
    if (row.reviewState === 'KEPT_AS_HISTORY') {
      dispositions.set(row.invoiceKey, 'KEPT_AS_HISTORY');
    } else if (invoices.get(row.invoiceKey)?.checksum === row.invoiceChecksum) {
      dispositions.set(row.invoiceKey, 'KNOWN');
    }
  }
  for (const row of (
    await tx.execute<{ key: string; review_state: string }>(sql`
    SELECT invoice_key AS key, review_state FROM legacy_service_candidates
    WHERE tenant_id = ${scope.tenantId}
      ${one === undefined ? sql`` : sql`AND invoice_key = ${one.key}`}
  `)
  ).rows) {
    if (dispositions.get(row.key) !== 'KEPT_AS_HISTORY') {
      dispositions.set(
        row.key,
        row.review_state === 'KEPT_AS_HISTORY' ? 'KEPT_AS_HISTORY' : 'KNOWN',
      );
    }
  }
  const carried = new Map<
    string,
    { active: boolean; ended: number; orders: number; corrected: boolean }
  >();
  const carriedOf = (key: string) => {
    const record = carried.get(key) ?? { active: false, ended: 0, orders: 0, corrected: false };
    carried.set(key, record);
    return record;
  };
  const tenant = scope.tenantId;
  const refs = sql`AND (source_ref LIKE 'invoice:%' OR source_ref LIKE 'invoice-corrected:%')
      ${
        one === undefined
          ? sql``
          : sql`AND (source_ref = ${`invoice:${one.key}`} OR
        source_ref LIKE ${`invoice-corrected:${one.key}:%`})`
      }`;
  for (const row of (
    await tx.execute<{ source_ref: string; state: string; entity: string }>(sql`
    SELECT source_ref, state, 'service' AS entity FROM services WHERE tenant_id = ${tenant} ${refs}
    UNION ALL SELECT source_ref, state, 'order' FROM orders WHERE tenant_id = ${tenant} ${refs}
  `)
  ).rows) {
    const [, key] = row.source_ref.split(':');
    if (key === undefined) continue;
    const record = carriedOf(key);
    if (row.source_ref.startsWith('invoice-corrected:')) record.corrected = true;
    else if (row.entity === 'order') record.orders++;
    else if (row.state === 'TERMINATED') record.ended++;
    else record.active = true;
  }
  const reservations = new Set(
    (
      await tx.execute<{ namespace_key: string; username: string }>(sql`
    SELECT namespace_key, username FROM service_username_reservations
    WHERE tenant_id = ${tenant} ${one === undefined ? sql`` : sql`AND username = ${one.canonical}`}
  `)
    ).rows.map(({ namespace_key, username }) => JSON.stringify([namespace_key, username])),
  );
  const panelById = new Map(panels.map((panel) => [panel.id, panel]));
  return {
    importId: imported.id,
    panels,
    invoices,
    inputs(
      invoice: Invoice,
      reads: ReadonlyMap<string, TargetedInventory | null>,
      includeTrials: boolean,
      globallyTaken: ReadonlySet<string>,
    ): ProofInputs {
      const name = canonicalLegacyUsername(invoice.username ?? '') ?? '';
      // A panel whose read did not cover THIS name is unread for it, never "not there".
      const inventories = new Map<string, PanelInventory | null>();
      for (const [panelId, read] of reads) {
        inventories.set(panelId, inventoryFor(read, name));
      }
      const state = carried.get(invoice.key);
      return {
        invoice,
        panels,
        bindings,
        inventories,
        includeTrials,
        siblings: byUsername.get(name) ?? [],
        activity: activity.get(name) ?? [],
        verdicts: verdicts.get(invoice.key) ?? [],
        nameTaken: (panel, canonical) =>
          globallyTaken.has(canonical) ||
          globallyTaken.has(JSON.stringify([panelById.get(panel)?.namespace, canonical])) ||
          reservations.has(JSON.stringify([panelById.get(panel)?.namespace, canonical])),
        activeInvoice: state?.active ?? false,
        endedCount: state?.ended ?? 0,
        orderCount: state?.orders ?? 0,
        corrected: state?.corrected ?? false,
        customerId: customers.get(invoice.owner ?? ''),
        disposition: dispositions.get(invoice.key) ?? 'UNKNOWN',
        productId: shapes.get(invoice.shape ?? ''),
      };
    },
  };
}

export type Evidence = Awaited<ReturnType<typeof loadEvidence>>;
