import { OWNER_ROLE_KEY } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { repairArgs } from '../../../apps/api/src/maintenance/legacy-service-repair/args';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import {
  createAdmin,
  createTestContext,
  tenantA,
  type TestContext,
} from '../../integration/harness';
import { moneySnapshot, repairRig, type Rig } from './rig';

/**
 * Plan v3 §6.5 step 4 and §10.3 `apply-drift`: anything that changed since the reviewed plan
 * writes nothing for that item; more than 5 % of a batch changed stops the run
 * (DRIFT_THRESHOLD_EXCEEDED, §11.2); invalid authorization is refused before any write.
 */
let ctx: TestContext;
let rig: Rig;
const OWNER = '7000000301';

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
afterEach(async () => rig?.close());

const services = async () =>
  (await rig.db.execute(sql`SELECT id FROM services WHERE tenant_id = ${rig.t}`)).rows.length;
const runs = async () =>
  (await rig.db.execute(sql`SELECT id FROM legacy_import_runs WHERE tenant_id = ${rig.t}`)).rows
    .length;

/** `count` invoices of one customer on the rig's panel, every account served. */
async function seed(count: number) {
  rig = await repairRig(ctx, `drift-${count}`);
  await rig.customer(OWNER);
  const keys = Array.from({ length: count }, (_, n) => `abcd${(0x1000 + n).toString(16)}`);
  for (const [n, key] of keys.entries())
    await rig.invoice({ key, owner: OWNER, username: `Drift_${n}` });
  await rig.seal();
  await rig.serve(keys.map((_, n) => ({ username: `Drift_${n}` })));
  return keys;
}

describe('one approved item that changed', () => {
  let keys: string[];
  beforeEach(async () => {
    keys = await seed(1);
  }, 120_000);

  it('stops the run when the only account was renamed after the plan, writing nothing', async () => {
    const { plan } = await rig.plan();
    await rig.serve([{ username: 'Renamed_User' }]);
    const money = await moneySnapshot(rig.db);
    await expect(rig.apply(plan, keys)).rejects.toThrow('DRIFT_THRESHOLD_EXCEEDED');
    expect(await services()).toBe(0);
    expect(await moneySnapshot(rig.db)).toEqual(money);
    const run = await rig.db.execute<{ status: string }>(
      sql`SELECT status FROM legacy_import_runs WHERE tenant_id = ${rig.t}`,
    );
    expect(run.rows).toEqual([{ status: 'FAILED' }]);
  });

  it('stops the run when the archive revision changed after the plan, writing nothing', async () => {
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
        FROM legacy_invoice_archive WHERE tenant_id = ${rig.t} AND invoice_key = ${keys[0]}`);
    // Either the whole run refuses as incomplete evidence or the item drifts: never written.
    await expect(rig.apply(plan, keys)).rejects.toThrow(
      /^(DRIFT_THRESHOLD_EXCEEDED|INCOMPLETE_EVIDENCE)$/u,
    );
    expect(await services()).toBe(0);
  });

  it('refuses invalid authorization before writing anything', async () => {
    const { plan } = await rig.plan();
    const digest = sha256(JSON.stringify(plan));
    // The owner's approvals name a different plan than the one being applied.
    await expect(
      rig.apply(plan, keys, { digest, approvedDigest: sha256('another plan') }),
    ).rejects.toThrow('APPROVAL_MISMATCH');
    // An invoice the plan does not contain.
    await expect(rig.apply(plan, ['abcd0999'])).rejects.toThrow('APPROVAL_MISMATCH');
    // An active admin of the tenant who does not hold the owner role.
    const support = await createAdmin(rig.c, tenantA, {
      username: 'repair-support',
      roleKeys: ['support'],
    });
    await expect(rig.apply(plan, keys, { ownerId: support.id })).rejects.toThrow('OWNER_REQUIRED');
    // No reason: the arguments are refused before anything runs.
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
    expect(await runs(), 'no run row: every refusal happened before the run began').toBe(0);
    // The same plan with a valid authorization then adopts: the refusals left nothing behind.
    expect((await rig.apply(plan, keys)).outcomes).toEqual([
      expect.objectContaining({ key: keys[0], outcome: 'ADOPTED' }),
    ]);
  });
});

it('refuses a non-owner admin who holds every owner permission, writing nothing', async () => {
  const keys = await seed(1);
  const { plan } = await rig.plan();
  // A custom role (not the system owner role) granted a copy of every owner permission.
  const roleId = rig.c.ids.uuid();
  await rig.db.execute(sql`
    INSERT INTO roles (id, tenant_id, key, name, is_system)
    VALUES (${roleId}, ${rig.t}, 'repair_lookalike', 'Owner look-alike', false)`);
  const copied = await rig.db.execute(sql`
    INSERT INTO role_permissions (tenant_id, role_id, permission_key)
    SELECT rp.tenant_id, ${roleId}, rp.permission_key
      FROM role_permissions rp
      JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id
     WHERE rp.tenant_id = ${rig.t} AND r.key = ${OWNER_ROLE_KEY} AND r.is_system`);
  const owned = await rig.db.execute<{ keys: string[] }>(sql`
    SELECT array_agg(rp.permission_key ORDER BY rp.permission_key) AS keys
      FROM role_permissions rp
      JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id
     WHERE rp.tenant_id = ${rig.t} AND r.key = ${OWNER_ROLE_KEY} AND r.is_system`);
  const lookalike = await rig.db.execute<{ keys: string[] }>(sql`
    SELECT array_agg(permission_key ORDER BY permission_key) AS keys
      FROM role_permissions WHERE tenant_id = ${rig.t} AND role_id = ${roleId}`);
  expect(copied.rowCount, 'the owner role has permissions to copy').toBeGreaterThan(0);
  expect(lookalike.rows[0]?.keys, 'equivalent permissions').toEqual(owned.rows[0]?.keys);
  const admin = await createAdmin(rig.c, tenantA, {
    username: 'repair-lookalike',
    roleKeys: ['repair_lookalike'],
  });

  const money = await moneySnapshot(rig.db);
  await expect(rig.apply(plan, keys, { ownerId: admin.id })).rejects.toThrow('OWNER_REQUIRED');
  expect(await services()).toBe(0);
  expect(await runs(), 'refused before the run began').toBe(0);
  const audits = await rig.db.execute(sql`
    SELECT id FROM audit_logs
     WHERE tenant_id = ${rig.t} AND action LIKE 'legacy.service_repair.%' AND result = 'SUCCESS'`);
  expect(audits.rows, 'no repair was authorized or adopted').toEqual([]);
  expect(await moneySnapshot(rig.db), 'no wallet, debt or balance moved').toEqual(money);

  // The owner role is what authorizes: the same plan, by the owner, adopts.
  expect((await rig.apply(plan, keys)).outcomes).toEqual([
    expect.objectContaining({ key: keys[0], outcome: 'ADOPTED' }),
  ]);
});

it('skips a single changed item below the 5 % threshold and adopts the rest of the batch', async () => {
  const keys = await seed(21);
  const { plan } = await rig.plan();
  // 1 of 21 renamed = 4.8 %: the item is skipped, the run continues.
  await rig.serve(keys.map((_, n) => ({ username: n === 0 ? 'Renamed_0' : `Drift_${n}` })));
  const result = await rig.apply(plan, keys);
  expect(result.outcomes.find((row) => row.key === keys[0])?.outcome).toBe('SKIPPED_CHANGED');
  expect(result.outcomes.filter((row) => row.outcome === 'ADOPTED')).toHaveLength(20);
  expect(await services()).toBe(20);
}, 240_000);

describe('panel capacity', () => {
  let keys: string[];
  beforeEach(async () => {
    keys = await seed(2);
    // A legitimate exhausted panel: one free slot (the CHECK allows NULL or > 0 only).
    await rig.db.execute(sql`UPDATE panels SET max_services = 1 WHERE id = ${rig.panelId}`);
  }, 120_000);

  it('refuses a batch over capacity without a grant', async () => {
    const { plan } = await rig.plan();
    await expect(rig.apply(plan, keys)).rejects.toThrow('CAPACITY_EXCEEDED');
    expect(await services()).toBe(0);
  });

  it('refuses a grant that names another panel', async () => {
    const { plan } = await rig.plan();
    await expect(
      rig.apply(plan, keys, { extra: ['--allow-over-capacity', `${rig.c.ids.uuid()}:5`] }),
    ).rejects.toThrow('CAPACITY_EXCEEDED');
    expect(await services()).toBe(0);
  });

  it('adopts over capacity only for the granted panel and count', async () => {
    const { plan } = await rig.plan();
    const allowed = await rig.apply(plan, keys, {
      extra: ['--allow-over-capacity', `${rig.panelId}:1`],
    });
    expect(allowed.outcomes.map((row) => row.outcome)).toEqual(['ADOPTED', 'ADOPTED']);
    expect(await services()).toBe(2);
  }, 120_000);
});
