import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Container } from '../../../apps/api/src/container';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import {
  createTestContainer,
  createTestContext,
  testAppDatabaseUrl,
  testConfig,
  type TestContext,
} from '../../integration/harness';
import { withRepairLease } from '../../../apps/api/src/maintenance/legacy-service-repair/lease';
import { moneySnapshot, repairRig, type Rig } from './rig';

/** Plan v3 §10.3 `apply-idempotent`: twice, six at once, and crashes before/after a P6 commit. */
let ctx: TestContext;
let rig: Rig;
const KEY = 'abcd0301';

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
beforeEach(async () => {
  rig = await repairRig(ctx, 'idem');
  await rig.customer('7000000303');
  await rig.invoice({ key: KEY, owner: '7000000303', username: 'Idem_User' });
  await rig.seal();
  await rig.serve([{ username: 'Idem_User' }]);
}, 120_000);
afterEach(async () => rig?.close());

async function exactlyOne() {
  const n = async (q: ReturnType<typeof sql>) => (await rig.db.execute(q)).rows.length;
  expect(
    await n(
      sql`SELECT id FROM services WHERE tenant_id = ${rig.t} AND source_ref = ${`invoice:${KEY}`}`,
    ),
  ).toBe(1);
  expect(
    await n(
      sql`SELECT id FROM orders WHERE tenant_id = ${rig.t} AND source_ref = ${`invoice:${KEY}`}`,
    ),
  ).toBe(1);
  expect(
    await n(sql`SELECT id FROM service_username_reservations WHERE tenant_id = ${rig.t}`),
  ).toBe(1);
  expect(
    await n(sql`SELECT legacy_id FROM legacy_import_map WHERE tenant_id = ${rig.t}
                 AND legacy_table = 'invoice' AND legacy_id = ${KEY}`),
  ).toBe(1);
}

it('applies once and replays as ALREADY_ADOPTED', async () => {
  const { plan } = await rig.plan();
  expect((await rig.apply(plan, [KEY])).outcomes[0]?.outcome).toBe('ADOPTED');
  expect((await rig.apply(plan, [KEY])).outcomes[0]?.outcome).toBe('ALREADY_ADOPTED');
  await exactlyOne();
});

function processes(n: number): Container[] {
  const config = testConfig({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  return Array.from({ length: n }, () => {
    const container = createTestContainer(config, 'migration', {
      connection: 'application',
    } as never);
    container.setInstallationTenant(rig.t as never);
    return container;
  });
}

async function ownedByTheInvoiceOwner() {
  const rows = await rig.db.execute<{ telegram: string; audited: boolean }>(sql`
    SELECT c.telegram_user_id AS telegram,
           EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity_id = s.id::text
                    AND a.action = 'legacy.service_repair.adopt') AS audited
      FROM services s JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
     WHERE s.tenant_id = ${rig.t} AND s.source_ref = ${`invoice:${KEY}`}`);
  expect(rows.rows).toEqual([{ telegram: '7000000303', audited: true }]);
}

it('six concurrent CLI processes (the real lease) adopt exactly once; the rest are refused or replay', async () => {
  const { plan } = await rig.plan();
  const money = await moneySnapshot(rig.db);
  const containers = processes(6);
  try {
    const settled = await Promise.allSettled(
      containers.map((container) =>
        withRepairLease(testAppDatabaseUrl(), rig.t, (leaseLost) =>
          rig.apply(plan, [KEY], { container, leaseLost }),
        ),
      ),
    );
    const outcomes = settled.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.outcomes.map((row) => row.outcome) : [],
    );
    expect(outcomes.filter((outcome) => outcome === 'ADOPTED')).toHaveLength(1);
    expect(
      outcomes.every((outcome) => outcome === 'ADOPTED' || outcome === 'ALREADY_ADOPTED'),
    ).toBe(true);
    for (const result of settled) {
      if (result.status === 'rejected') expect(String(result.reason)).toContain('REPAIR_INTERLOCK');
    }
  } finally {
    await Promise.all(containers.map((container) => container.shutdown()));
  }
  await exactlyOne();
  await ownedByTheInvoiceOwner();
  expect(await moneySnapshot(rig.db)).toEqual(money);
  const runs = await rig.db.execute<{ status: string }>(
    sql`SELECT status FROM legacy_import_runs WHERE tenant_id = ${rig.t}`,
  );
  expect(runs.rows).toEqual([{ status: 'COMPLETED' }]);
}, 180_000);

it('without the lease, the database alone still allows exactly one adoption (defense in depth)', async () => {
  // Bypasses the CLI's process lease on purpose. Racers that start before the winner's
  // commit re-prove the item, find it ALREADY_RESTORED, count it as drift and stop the run
  // (DRIFT_THRESHOLD_EXCEEDED); others meet the per-invoice lock or the unique indexes.
  // Whatever each racer reports, the rows below must hold: one service, order, reservation
  // and map row, the invoice owner's, with its audit row, and no money moved.
  const { plan } = await rig.plan();
  const money = await moneySnapshot(rig.db);
  const containers = processes(6);
  try {
    const settled = await Promise.allSettled(
      containers.map((container) => rig.apply(plan, [KEY], { container })),
    );
    const outcomes = settled.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.outcomes.map((row) => row.outcome) : [],
    );
    expect(outcomes.filter((outcome) => outcome === 'ADOPTED').length).toBeLessThanOrEqual(1);
    expect(
      outcomes.every((outcome) => outcome === 'ADOPTED' || outcome === 'ALREADY_ADOPTED'),
    ).toBe(true);
    for (const result of settled) {
      if (result.status === 'rejected')
        expect(String(result.reason)).toMatch(
          /DRIFT_THRESHOLD_EXCEEDED|REPAIR_INTERLOCK|APPROVAL_MISMATCH|could not serialize|deadlock detected|duplicate key/u,
        );
    }
  } finally {
    await Promise.all(containers.map((container) => container.shutdown()));
  }
  await exactlyOne();
  await ownedByTheInvoiceOwner();
  expect(await moneySnapshot(rig.db)).toEqual(money);
  // A fresh plan proposes nothing more for this invoice.
  const again = await rig.plan();
  expect(again.plan.items).toEqual([]);
}, 180_000);

it('a crash after the P6 commit leaves the run RUNNING; the same plan resumes and never adopts twice', async () => {
  const { plan } = await rig.plan();
  // The process dies while finishing: the lease is gone from that moment, so the run is
  // left RUNNING exactly as a killed container leaves it.
  let killed = false;
  const crashing = {
    ...rig.c,
    audit: new Proxy(rig.c.audit, {
      get(target, property, receiver) {
        if (property !== 'record') return Reflect.get(target, property, receiver);
        return (...args: Parameters<typeof rig.c.audit.record>) => {
          if (args[2].action === 'legacy.service_repair.finish') {
            killed = true;
            throw new Error('process killed');
          }
          return target.record(...args);
        };
      },
    }),
  } as Container;
  await expect(
    rig.apply(plan, [KEY], { container: crashing, leaseLost: () => killed }),
  ).rejects.toThrow('process killed');
  const runs = await rig.db.execute<{ status: string }>(
    sql`SELECT status FROM legacy_import_runs WHERE tenant_id = ${rig.t}`,
  );
  expect(runs.rows).toEqual([{ status: 'RUNNING' }]);
  const resumed = await rig.apply(plan, [KEY]);
  expect(resumed.outcomes[0]?.outcome).toMatch(/^(ALREADY_ADOPTED|ADOPTED)$/u);
  await exactlyOne();
  const after = await rig.db.execute<{ status: string }>(
    sql`SELECT status FROM legacy_import_runs WHERE tenant_id = ${rig.t}`,
  );
  expect(after.rows).toEqual([{ status: 'COMPLETED' }]);
}, 120_000);

it('the adoption lane cannot resume the tool’s run (its fingerprint is the plan’s, never a source’s)', async () => {
  const { plan } = await rig.plan();
  await rig.apply(plan, [KEY]);
  const rows = await rig.db.execute<{
    code_version: string;
    source_fingerprint: string;
    mode: string;
  }>(
    sql`SELECT code_version, source_fingerprint, mode FROM legacy_import_runs WHERE tenant_id = ${rig.t}`,
  );
  expect(rows.rows[0]).toMatchObject({
    mode: 'ADOPT_APPROVED',
    source_fingerprint: sha256(`legacy-service-repair:${sha256(JSON.stringify(plan))}`),
  });
  expect(rows.rows[0]?.code_version).toMatch(/^legacy-service-repair\+/u);
});
