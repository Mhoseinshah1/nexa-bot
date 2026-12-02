import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { UserId } from '@nexa/contracts';
import { createTestContext, type TestContext } from '../../integration/harness';
import { repairRig, type Rig } from './rig';

/**
 * Plan v3 §10.3 `removal`: a restored service is an ordinary Nexa row. After the tool has
 * run, ONLY runtime APIs are used here (the static half — nothing in the runtime imports
 * the tool — is `tests/unit/legacy-service-repair-boundary.test.ts`).
 */
let ctx: TestContext;
let rig: Rig;
let serviceId: string;
let customerId: string;

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
  rig = await repairRig(ctx, 'removal');
  customerId = await rig.customer('7000000307');
  await rig.invoice({ key: 'abcd0601', owner: '7000000307', username: 'Removal_User' });
  await rig.seal();
  await rig.serve([{ username: 'Removal_User' }]);
  const { plan } = await rig.plan();
  serviceId = (await rig.apply(plan, ['abcd0601'])).outcomes[0]!.serviceId!;
  rig.panel.intercept = null; // from here on the panel behaves as itself: the tool is gone
}, 180_000);
afterAll(async () => {
  await rig?.close();
  await ctx?.close();
});

const writes = () => rig.panel.requests.filter((request) => request.method !== 'GET').length;

it('is listed for its owner and quotable like any service', async () => {
  const page = await rig.c.provisioning.pageForCustomer(rig.scope, customerId as UserId, 1);
  expect(page.items.map((item) => item.id)).toEqual([serviceId]);
  const record = await rig.c.provisioning.getForCustomer(
    rig.scope,
    customerId as UserId,
    serviceId,
  );
  await expect(
    rig.c.commercialActions.availableFor(rig.scope, rig.actor, record as never),
  ).resolves.toBeDefined();
});

it('suspends and resumes with exactly one provider write each', async () => {
  for (const type of ['SUSPEND', 'RESUME'] as const) {
    const before = writes();
    await rig.c.provisioning.requestFromOperator(rig.scope, rig.ownerActor, serviceId, type, {
      idempotencyKey: `removal-${type}`,
    });
    for (let n = 0; n < 3; n += 1) await rig.c.provisionerLoop.tick();
    expect(writes() - before, type).toBe(1);
  }
  const state = await rig.db.execute<{ state: string }>(
    sql`SELECT state FROM services WHERE id = ${serviceId}`,
  );
  expect(state.rows[0]?.state).toBe('ACTIVE');
}, 120_000);

it('leaves no RUNNING repair run behind to retire', async () => {
  const runs = await rig.db.execute(sql`
    SELECT id FROM legacy_import_runs WHERE tenant_id = ${rig.t}
       AND code_version LIKE 'legacy-service-repair+%' AND status = 'RUNNING'`);
  expect(runs.rows).toEqual([]);
});
