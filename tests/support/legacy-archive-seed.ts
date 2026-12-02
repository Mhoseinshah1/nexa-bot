import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../../apps/api/src/infrastructure/persistence/database';

const HASH = 'a'.repeat(64);
const LIVE = new Set(['active', 'disabled', 'disabledn', 'disablebyadmin', 'end_of_volume']);

/** A finished `.nxpkg` import for `tenantId` whose panel bindings are `bindings` (code → panel id). */
export async function seedFinishedImport(
  db: Database,
  tenantId: string,
  adminId: string,
  bindings: Readonly<Record<string, string>> = {},
): Promise<void> {
  const panelBindings = Object.entries(bindings).map(([codePanel, panelId]) => ({
    codePanel,
    panelId,
  }));
  await db.execute(sql`
    INSERT INTO legacy_nxpkg_imports
      (id, tenant_id, status, file_name, file_path, file_sha256, file_bytes, package_import_id,
       requested_by_admin_id, adopt_report, finished_at, created_at, updated_at, panel_bindings)
    VALUES (${randomUUID()}, ${tenantId}, 'ADOPT_DONE', 'synthetic.nxpkg', '/nonexistent/fixture',
      ${HASH}, 1, ${`held-${randomUUID()}`}, ${adminId}, '{}'::jsonb, now(), now(), now(),
      ${JSON.stringify(panelBindings)}::jsonb)`);
}

/**
 * One archived Mirza invoice for `tenantId`, at `revision` (default 1, FIRST_SEEN). A later
 * revision is what a later archive run appends when the source row changed (ROW_CHANGED):
 * the archive is append-only, so a newer state is a newer row, never an update.
 */
export async function seedArchivedInvoice(
  db: Database,
  tenantId: string,
  row: {
    readonly key: string;
    readonly username: string;
    readonly status?: string;
    readonly panelCode?: string | null;
    readonly owner?: string;
    readonly revision?: number;
  },
): Promise<void> {
  const status = row.status ?? 'active';
  const revision = row.revision ?? 1;
  const first = revision === 1;
  const code = row.panelCode === undefined ? 'rp1' : row.panelCode;
  const live = LIVE.has(status);
  const classification = !live ? 'NOT_LIVE' : code === null ? 'NO_PANEL' : 'LIVE_CANDIDATE';
  const run = randomUUID();
  await db.execute(sql`
    INSERT INTO legacy_invoice_archive_runs (id, tenant_id, state, read_set_version,
      read_set_fingerprint, source_fingerprint, source_schema_hash, source_engine, synthetic,
      source_invoice_rows, source_user_rows, source_product_rows, promoted_rows, inserted_new,
      inserted_revision, missing_in_snapshot, archive_invoices_after, started_at, verified_at,
      finished_at, updated_at)
    VALUES (${run}, ${tenantId}, 'COMPLETED', 1, ${HASH}, ${HASH}, ${HASH},
      'SYNTHETIC_FIXTURE', true, 1, 1, 0, 1, ${first ? 1 : 0}, ${first ? 0 : 1}, 0, 1,
      now(), now(), now(), now())`);
  await db.execute(sql`
    INSERT INTO legacy_invoice_archive (id, tenant_id, run_id, invoice_key, revision, revision_reason,
      key_shape_evidenced, raw_row, row_checksum, archive_checksum, classification, live, status,
      is_test, legacy_user_id, owner_present, username, panel_code, product_ref, price_note,
      sold_at_note, read_set_fingerprint, source_fingerprint, normalization_version, archived_at)
    VALUES (${randomUUID()}, ${tenantId}, ${run}, ${row.key}, ${revision},
      ${first ? 'FIRST_SEEN' : 'ROW_CHANGED'}, true,
      '{}'::jsonb, ${first ? HASH : 'b'.repeat(64)}, ${HASH}, ${classification}, ${live}, ${status}, false,
      ${row.owner ?? '7000000202'}, true, ${row.username}, ${code}, 'NONE', 'ABSENT', 'ABSENT',
      ${HASH}, ${HASH}, 'legacy-invoice-archive:v1', now())`);
}
