import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { repairArgs } from '../../../apps/api/src/maintenance/legacy-service-repair/args';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import {
  createAdmin,
  createTestContext,
  tenantA,
  type TestContext,
} from '../../integration/harness';
import { repairRig, type Rig } from './rig';

/** Plan v3 §10.3 `apply-drift`: anything that changed since the reviewed plan writes nothing. */
let ctx: TestContext;
let rig: Rig;
const KEY = 'abcd0101';
const OWNER = '7000000301';

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
beforeEach(async () => {
  rig = await repairRig(ctx, 'drift');
  await rig.customer(OWNER);
  await rig.invoice({ key: KEY, owner: OWNER, username: 'Drift_User' });
  await rig.seal();
  await rig.serve([{ username: 'Drift_User' }]);
}, 120_000);
afterEach(async () => rig?.close());

const services = async () =>
  (await rig.db.execute(sql`SELECT id FROM services WHERE tenant_id = ${rig.t}`)).rows.length;

it('skips an account renamed between plan and apply', async () => {
  const { plan } = await rig.plan();
  await rig.serve([{ username: 'Renamed_User' }]);
  const result = await rig.apply(plan, [KEY]);
  expect(result.outcomes).toEqual([{ key: KEY, outcome: 'SKIPPED_CHANGED' }]);
  expect(await services()).toBe(0);
});

it('skips an archive revision that changed after the plan', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`
    INSERT INTO legacy_invoice_archive (id, tenant_id, run_id, invoice_key, revision, revision_reason,
      key_shape_evidenced, raw_row, row_checksum, archive_checksum, classification, live, status,
      is_test, legacy_user_id, owner_present, username, panel_code, product_ref, price_note, sold_at,
      read_set_fingerprint, source_fingerprint, normalization_version, archived_at)
    SELECT gen_random_uuid(), tenant_id, run_id, invoice_key, 2, 'ROW_CHANGED', key_shape_evidenced,
      raw_row, ${'b'.repeat(64)}, archive_checksum, classification, live, status, is_test,
      legacy_user_id, owner_present, username, panel_code, product_ref, price_note, sold_at,
      read_set_fingerprint, source_fingerprint, normalization_version, now()
      FROM legacy_invoice_archive WHERE tenant_id = ${rig.t} AND invoice_key = ${KEY}`);
  const outcome = await rig.apply(plan, [KEY]).then(
    (result) => result.outcomes[0]?.outcome,
    (error: Error) => error.message,
  );
  // Either the item is skipped or the whole run refuses as incomplete; never written.
  expect(outcome).toMatch(/^(SKIPPED_CHANGED|INCOMPLETE_EVIDENCE)$/u);
  expect(await services()).toBe(0);
});

it('refuses a tampered approvals digest, an unlisted invoice, a non-owner and a missing reason', async () => {
  const { plan } = await rig.plan();
  await expect(rig.apply(plan, [KEY], { digest: sha256('tampered') })).rejects.toThrow(
    'APPROVAL_MISMATCH',
  );
  await expect(rig.apply(plan, ['abcd0999'])).rejects.toThrow('APPROVAL_MISMATCH');
  const support = await createAdmin(rig.c, tenantA, {
    username: 'repair-support',
    roleKeys: ['support'],
  });
  await expect(rig.apply(plan, [KEY], { ownerId: support.id })).rejects.toThrow('OWNER_REQUIRED');
  expect(() =>
    repairArgs([
      'apply',
      '--tenant',
      rig.t,
      '--owner-admin-id',
      rig.ownerId,
      '--running-release',
      '1.2.0',
      '--plan',
      '/repair/plan.json',
      '--approvals',
      '/repair/approvals.json',
    ]),
  ).toThrow();
  expect(await services()).toBe(0);
  expect((await rig.db.execute(sql`SELECT id FROM legacy_import_runs`)).rows).toEqual([]);
});

it('refuses a batch over panel capacity without the explicit per-panel flag', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`UPDATE panels SET max_services = 0 WHERE id = ${rig.panelId}`);
  await expect(rig.apply(plan, [KEY])).rejects.toThrow('CAPACITY_EXCEEDED');
  expect(await services()).toBe(0);
}, 120_000);

it('adopts over capacity only for the panel and count the owner allowed', async () => {
  const { plan } = await rig.plan();
  await rig.db.execute(sql`UPDATE panels SET max_services = 0 WHERE id = ${rig.panelId}`);
  const allowed = await rig.apply(plan, [KEY], {
    extra: ['--allow-over-capacity', `${rig.panelId}:1`],
  });
  expect(allowed.outcomes[0]?.outcome).toBe('ADOPTED');
  expect(await services()).toBe(1);
}, 120_000);
