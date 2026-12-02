import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../../integration/harness';
import { listRequests, repairRig, tableCounts, type Rig } from './rig';

/** Plan v3 §10.3 `audit-plan-readonly`: audit and plan write no row of any kind. */
let ctx: TestContext;
let rig: Rig;

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
beforeEach(async () => {
  rig = await repairRig(ctx, 'readonly');
  await rig.customer('7000000304');
  await rig.invoice({ key: 'abcd0401', owner: '7000000304', username: 'Read_User' });
  await rig.invoice({ key: 'abcd0402', owner: '7000000305', username: 'Deferred_User' });
  await rig.seal();
  await rig.serve([{ username: 'Read_User' }, { username: 'Deferred_User' }]);
}, 120_000);
afterEach(async () => rig?.close());

it('leaves every table, including audit_logs, runs and idempotency, unchanged', async () => {
  const before = await tableCounts(rig.db);
  const requests = rig.panel.requests.length;
  const planned = await rig.plan();
  await rig.plan(['--invoice', 'abcd0401']);
  expect(planned.classified).toEqual(
    expect.arrayContaining([
      { key: 'abcd0401', outcome: 'PROVEN' },
      expect.objectContaining({ key: 'abcd0402', outcome: 'WAITING_FOR_CUSTOMER' }),
    ]),
  );
  expect(await tableCounts(rig.db)).toEqual(before);
  expect(rig.panel.requests.slice(requests).every((request) => request.method === 'GET')).toBe(
    true,
  );
  // RickPanel's list route repairs proxy-less users while listing: never called.
  expect(listRequests(rig.panel.requests.slice(requests))).toBe(0);
});
