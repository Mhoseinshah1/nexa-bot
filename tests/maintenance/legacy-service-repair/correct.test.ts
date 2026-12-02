import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { repairArgs } from '../../../apps/api/src/maintenance/legacy-service-repair/args';
import { correct } from '../../../apps/api/src/maintenance/legacy-service-repair/correct';
import { createTestContext, type TestContext } from '../../integration/harness';
import { repairRig, tableCounts, moneySnapshot, type Rig } from './rig';

/** Plan v3 §7 / §10.3 `correct`: local rows only, never a provider call, refusals change nothing. */
let ctx: TestContext;
let rig: Rig;
let serviceId: string;
const KEY = 'abcd0501';

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
beforeEach(async () => {
  rig = await repairRig(ctx, 'correct');
  await rig.customer('7000000306');
  await rig.invoice({ key: KEY, owner: '7000000306', username: 'Correct_User' });
  await rig.seal();
  await rig.serve([{ username: 'Correct_User' }]);
  const { plan } = await rig.plan();
  serviceId = (await rig.apply(plan, [KEY])).outcomes[0]!.serviceId!;
}, 120_000);
afterEach(async () => rig?.close());

const args = (ack: readonly string[] = []) =>
  repairArgs([
    'correct',
    '--tenant',
    rig.t,
    '--owner-admin-id',
    rig.ownerId,
    '--reason',
    'synthetic correction',
    '--service-id',
    serviceId,
    '--running-release',
    '1.2.0',
    ...(ack.length === 0 ? [] : ['--ack-operations', ack.join(',')]),
  ]);
const held = async () =>
  (
    await rig.db.execute<{ held: boolean }>(
      sql`SELECT public.nexa_legacy_name_held(${rig.panelId}::uuid, 'correct_user') AS held`,
    )
  ).rows[0]?.held;

it('ends the local association only: zero provider calls, reservation released, name held again', async () => {
  expect(await held()).toBe(false);
  const money = await moneySnapshot(rig.db);
  const requests = rig.panel.requests.length;
  expect(await correct(rig.c, rig.scope, rig.actor, args(), () => false)).toMatchObject({
    outcome: 'CORRECTED',
  });
  expect(rig.panel.requests.length, 'no provider request at all').toBe(requests);
  expect(rig.panel.users.has('Correct_User')).toBe(true);
  const row = await rig.db.execute<{ state: string; source_ref: string }>(
    sql`SELECT state, source_ref FROM services WHERE id = ${serviceId}`,
  );
  expect(row.rows[0]).toEqual({ state: 'TERMINATED', source_ref: `invoice-corrected:${KEY}:1` });
  expect(
    (
      await rig.db.execute(
        sql`SELECT id FROM service_username_reservations WHERE tenant_id = ${rig.t}`,
      )
    ).rows,
  ).toEqual([]);
  expect(
    (await rig.db.execute(sql`SELECT id FROM provisioning_operations WHERE tenant_id = ${rig.t}`))
      .rows,
  ).toEqual([]);
  expect(await held(), 'A3 holds the name again for new buyers').toBe(true);
  expect(await moneySnapshot(rig.db)).toEqual(money);
  const { plan } = await rig.plan();
  expect(plan.items).toEqual([]);
});

it('refuses while an operation is open, and until every provider-writing operation is acknowledged', async () => {
  const op = await rig.c.provisioning.requestFromOperator(
    rig.scope,
    rig.ownerActor,
    serviceId,
    'SUSPEND',
    {
      idempotencyKey: 'correct-open-op',
    },
  );
  const before = await tableCounts(rig.db);
  await expect(correct(rig.c, rig.scope, rig.actor, args(), () => false)).rejects.toThrow(
    /CORRECTION_OPERATIONS_UNACKNOWLEDGED|CORRECTION_REFUSED/u,
  );
  expect(await tableCounts(rig.db)).toEqual(before);
  for (let n = 0; n < 3; n += 1) await rig.c.provisionerLoop.tick();
  const done = await rig.db.execute<{ state: string }>(
    sql`SELECT state FROM provisioning_operations WHERE id = ${op.id}`,
  );
  expect(done.rows[0]?.state).toMatch(/^(SUCCEEDED|FAILED)$/u);
  await expect(correct(rig.c, rig.scope, rig.actor, args(), () => false)).rejects.toThrow(
    'CORRECTION_OPERATIONS_UNACKNOWLEDGED',
  );
  const requests = rig.panel.requests.length;
  expect(await correct(rig.c, rig.scope, rig.actor, args([op.id]), () => false)).toMatchObject({
    outcome: 'CORRECTED',
  });
  expect(rig.panel.requests.length).toBe(requests);
}, 120_000);

it('changes nothing when the process lease is lost mid-correction', async () => {
  const lost = await correct(rig.c, rig.scope, rig.actor, args(), () => true).then(
    () => 'CORRECTED',
    (error: Error) => error.message,
  );
  expect(lost).toMatch(/CORRECTION_REFUSED|REPAIR_INTERLOCK/u);
  const row = await rig.db.execute<{ state: string }>(
    sql`SELECT state FROM services WHERE id = ${serviceId}`,
  );
  expect(row.rows[0]?.state).not.toBe('TERMINATED');
});
