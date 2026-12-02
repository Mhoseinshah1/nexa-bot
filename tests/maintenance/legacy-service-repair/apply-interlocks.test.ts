import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { PgLegacyImportProcessLock } from '../../../apps/api/src/modules/platform/legacy-importer/infrastructure/pg-legacy-import-process-lock';
import {
  createTestContext,
  testAppDatabaseUrl,
  testOwnerDatabaseUrl,
  type TestContext,
} from '../../integration/harness';
import { repairRig, type Rig } from './rig';

/** Plan v3 §10.3 `apply-interlocks`: the tool never runs beside an import, a cleanup or another run. */
let ctx: TestContext;
let rig: Rig;
const KEY = 'abcd0201';

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
beforeEach(async () => {
  rig = await repairRig(ctx, 'lock');
  await rig.customer('7000000302');
  await rig.invoice({ key: KEY, owner: '7000000302', username: 'Lock_User' });
  await rig.seal();
  await rig.serve([{ username: 'Lock_User' }]);
}, 120_000);
afterEach(async () => rig?.close());

const nothingWritten = async () => {
  expect(
    (await rig.db.execute(sql`SELECT id FROM services WHERE tenant_id = ${rig.t}`)).rows,
  ).toEqual([]);
};

it('refuses while a .nxpkg import is not terminal', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`
    INSERT INTO legacy_nxpkg_imports (id, tenant_id, status, file_name, file_path, file_sha256, file_bytes,
      requested_by_admin_id, created_at, updated_at)
    VALUES (gen_random_uuid(), ${rig.t}, 'UPLOADED', 'next.nxpkg', '/x', ${'a'.repeat(64)}, 1,
      ${rig.ownerId}, now(), now())`);
  await expect(rig.apply(plan, [KEY])).rejects.toThrow('REPAIR_INTERLOCK');
  await nothingWritten();
});

it('refuses while a legacy cleanup run is not terminal', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`
    INSERT INTO legacy_compaction_runs (id, tenant_id, state, reason, requested_at, updated_at)
    VALUES (gen_random_uuid(), ${rig.t}, 'REQUESTED', 'INITIAL', now(), now())`);
  await expect(rig.apply(plan, [KEY])).rejects.toThrow('REPAIR_INTERLOCK');
  await nothingWritten();
});

it('refuses while another legacy import run is RUNNING', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`
    INSERT INTO legacy_import_runs (id, tenant_id, mode, status, source_fingerprint, code_version,
      started_at, last_progress_at)
    VALUES (gen_random_uuid(), ${rig.t}, 'APPLY', 'RUNNING', ${'d'.repeat(64)}, 'lane', now(), now())`);
  await expect(rig.apply(plan, [KEY])).rejects.toThrow('REPAIR_INTERLOCK');
  await nothingWritten();
});

it('cannot take the tenant process lock while the importer or lane holds it', async () => {
  const url = testAppDatabaseUrl(testOwnerDatabaseUrl());
  const lane = await new PgLegacyImportProcessLock(url).tryAcquire(rig.t as never);
  expect(lane).not.toBeNull();
  try {
    expect(await new PgLegacyImportProcessLock(url).tryAcquire(rig.t as never)).toBeNull();
  } finally {
    await lane?.release();
  }
});
