import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadEvidence } from '../../../apps/api/src/maintenance/legacy-service-repair/evidence';
import { readonly } from '../../../apps/api/src/maintenance/legacy-service-repair/plan';
import { createTestContext, type TestContext } from '../../integration/harness';
import { repairRig, type Rig } from './rig';

/**
 * Plan v3 §10.3 `scale` (initial targets: evidence load ≤ 5 min and ≤ 1.5 GB RSS).
 * Full size runs with REPAIR_SCALE=1 (the scheduled repair workflow); otherwise a 2 % sample.
 */
const FULL = process.env['REPAIR_SCALE'] === '1';
const INVOICES = FULL ? 130_000 : 2_600;
const OPERATIONS = FULL ? 80_000 : 1_600;
let ctx: TestContext;
let rig: Rig;

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  rig = await repairRig(ctx, 'scale');
  const run = await rig.db.execute<{ id: string }>(
    sql`SELECT id FROM legacy_invoice_archive_runs WHERE tenant_id = ${rig.t} LIMIT 1`,
  );
  await rig.db.execute(sql`
    INSERT INTO legacy_invoice_archive (id, tenant_id, run_id, invoice_key, revision, revision_reason,
      key_shape_evidenced, raw_row, row_checksum, archive_checksum, classification, live, status,
      is_test, legacy_user_id, owner_present, username, panel_code, product_ref, price_note, sold_at,
      read_set_fingerprint, source_fingerprint, normalization_version, archived_at)
    SELECT gen_random_uuid(), ${rig.t}, ${run.rows[0]!.id}, (8000000 + g)::text || 'abcd', 1, 'FIRST_SEEN', true,
      '{"Volume":"50","Service_time":"30","is_custom":"0"}'::jsonb, md5(g::text) || md5(g::text),
      ${'a'.repeat(64)}, 'LIVE_CANDIDATE', true, 'active', false, (7000000000 + g % 200000)::text, true,
      'scale_' || g, 'rp1', 'NONE', 'ABSENT', '2026-01-01T00:00:00Z'::timestamptz,
      ${'a'.repeat(64)}, ${'a'.repeat(64)}, 'legacy-invoice-archive:v1', now()
      FROM generate_series(1, ${INVOICES}) g`);
  await rig.db.execute(sql`
    INSERT INTO legacy_history_records (id, tenant_id, nxpkg_import_id, package_import_id, record_type,
      idempotency_key, payload, created_at)
    SELECT gen_random_uuid(), ${rig.t}, ${rig.importId}, 'pkg-scale', 'service_operation',
      'legacy:scale:op:' || g,
      jsonb_build_object('panel_account_username', 'scale_' || (1 + g % ${INVOICES}),
        'owner', jsonb_build_object('raw', (7000000000 + g % 200000)::text),
        'operation_type', jsonb_build_object('raw', 'extend_user'),
        'time', jsonb_build_object('local', '2026-01-05T10:00:00', 'time_zone', 'Asia/Tehran', 'parse_note', 'OK')),
      now() FROM generate_series(1, ${OPERATIONS}) g`);
  await rig.seal();
}, 1_800_000);
afterAll(async () => {
  await rig?.close();
  await ctx?.close();
});

it(`loads the audit evidence for ${INVOICES} invoices and ${OPERATIONS} operations within budget`, async () => {
  const started = performance.now();
  const evidence = await readonly(rig.c, rig.scope, (tx) =>
    loadEvidence(tx, rig.scope, new Date()),
  );
  const seconds = (performance.now() - started) / 1000;
  const rssMb = process.memoryUsage().rss / 1024 / 1024;
  console.info(
    `repair scale: ${INVOICES} invoices, ${OPERATIONS} ops, ${seconds.toFixed(1)} s, ${rssMb.toFixed(0)} MB RSS`,
  );
  expect(evidence.invoices.size).toBe(INVOICES);
  expect(seconds).toBeLessThan(300);
  expect(rssMb).toBeLessThan(1536);
}, 600_000);
