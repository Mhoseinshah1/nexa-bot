import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { emptyPanelRequestCounts } from '../../../apps/api/src/maintenance/legacy-service-repair/panel';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import { createTestContext, type TestContext } from '../../integration/harness';
import { listRequests, moneySnapshot, repairRig, tableCounts, type Rig } from './rig';

/**
 * Targeted read (RickPanel blocker): the repair learns the panel only from
 * `GET api/user/{name}`, for the names a decision needs, and sends ZERO `GET api/users`
 * requests in audit, plan, deferred handling and apply. A name it did not read is never
 * decided as absent.
 */
let ctx: TestContext;
let rig: Rig;

beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterAll(async () => ctx?.close());
afterEach(async () => rig?.close());

const OWNER = '7000000501';
const after = () => rig.panel.requests.slice(rig.servedFrom());
const single = /^\/api\/user\/[^/?#]+$/u;
const services = async () =>
  (await rig.db.execute(sql`SELECT id FROM services WHERE tenant_id = ${rig.t}`)).rows.length;

it('plan, scoped plan, deferred and apply send only single-user GETs, never the list', async () => {
  rig = await repairRig(ctx, 'targeted-zero-list');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0501', owner: OWNER, username: 'Read_User' });
  await rig.invoice({ key: 'abcd0502', owner: '7000000599', username: 'Deferred_User' });
  await rig.invoice({ key: 'abcd0503', owner: OWNER, username: 'Trial_User', test: true });
  await rig.seal();
  await rig.serve([
    { username: 'Read_User' },
    { username: 'Deferred_User' },
    { username: 'Trial_User' },
  ]);

  const counts = emptyPanelRequestCounts();
  const before = await tableCounts(rig.db);
  const planned = await rig.plan([], counts);
  expect(planned.classified).toEqual(
    expect.arrayContaining([
      { key: 'abcd0501', outcome: 'PROVEN' },
      expect.objectContaining({ key: 'abcd0502', outcome: 'WAITING_FOR_CUSTOMER' }),
    ]),
  );
  // The trial is excluded before any panel read: its name is never asked for.
  expect(planned.classified.find((row) => row.key === 'abcd0503')?.outcome).not.toBe('PROVEN');
  expect(after().some((request) => /trial_user/iu.test(request.path))).toBe(false);
  expect(await tableCounts(rig.db)).toEqual(before);

  const scoped = emptyPanelRequestCounts();
  const mark = rig.panel.requests.length;
  await rig.plan(['--invoice', 'abcd0501'], scoped);
  const scopedPaths = rig.panel.requests.slice(mark).map((request) => request.path.toLowerCase());
  expect(scopedPaths.length).toBeGreaterThan(0);
  expect(scopedPaths.every((path) => path === '/api/user/read_user')).toBe(true);

  const applied = emptyPanelRequestCounts();
  const run = await rig.apply(planned.plan, ['abcd0501'], { panelRequests: applied });
  expect(run.outcomes).toEqual([
    { key: 'abcd0501', outcome: 'ADOPTED', serviceId: expect.any(String) },
  ]);

  expect(listRequests(after())).toBe(0);
  expect(
    after().filter((request) => !(request.method === 'GET' && single.test(request.path))),
  ).toEqual([]);
  for (const one of [counts, scoped, applied]) {
    expect(one.list).toBe(0);
    expect(one.other).toBe(0);
    expect(one.blocked).toBe(0);
    expect(one.blockedList).toBe(0);
  }
  expect(counts.singleUser + scoped.singleUser + applied.singleUser).toBe(after().length);
});

it('a name read and answered 404 under every known spelling is NOT_ON_PANEL', async () => {
  rig = await repairRig(ctx, 'targeted-not-on-panel');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0511', owner: OWNER, username: 'Gone_User' });
  await rig.seal();
  await rig.serve([{ username: 'Someone_Else' }]);
  const { classified } = await rig.plan();
  expect(classified).toEqual([
    expect.objectContaining({ key: 'abcd0511', outcome: 'NOT_ON_PANEL' }),
  ]);
  const asked = after().map((request) => decodeURIComponent(request.path));
  expect(new Set(asked)).toEqual(new Set(['/api/user/Gone_User', '/api/user/gone_user']));
});

it('two exact spellings on a case-sensitive panel are CASE_COLLISION, not a match', async () => {
  rig = await repairRig(ctx, 'targeted-collision');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0521', owner: OWNER, username: 'Dup_User' });
  await rig.seal();
  await rig.serve([{ username: 'Dup_User' }, { username: 'dup_user' }], { lookup: 'sensitive' });
  const { classified } = await rig.plan();
  expect(classified).toEqual([
    expect.objectContaining({ key: 'abcd0521', outcome: 'CASE_COLLISION' }),
  ]);
});

it('created_at without a UTC offset is TIME_EVIDENCE_MISSING', async () => {
  rig = await repairRig(ctx, 'targeted-time');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0531', owner: OWNER, username: 'Naive_User' });
  await rig.seal();
  await rig.serve([{ username: 'Naive_User', createdAt: '2026-01-01 00:00:01' }]);
  const { classified } = await rig.plan();
  expect(classified).toEqual([
    expect.objectContaining({ key: 'abcd0531', outcome: 'TIME_EVIDENCE_MISSING' }),
  ]);
});

it('the plan binds the subscription link from the single-user record', async () => {
  rig = await repairRig(ctx, 'targeted-link');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0541', owner: OWNER, username: 'Link_User' });
  await rig.seal();
  await rig.serve([{ username: 'Link_User', subscriptionPath: '/sub/linktoken0001' }]);
  const { plan } = await rig.plan();
  expect(plan.items[0]?.row.subscriptionUrlSha256).toBe(
    sha256(`${rig.panel.baseUrl.replace(/\/+$/u, '')}/sub/linktoken0001`),
  );
});

it('any failed single-user read fails the panel closed: INVENTORY_INCOMPLETE, nothing written', async () => {
  rig = await repairRig(ctx, 'targeted-fail');
  await rig.customer(OWNER);
  await rig.invoice({ key: 'abcd0551', owner: OWNER, username: 'Ok_User' });
  await rig.invoice({ key: 'abcd0552', owner: OWNER, username: 'Broken_User' });
  await rig.seal();
  await rig.serve([{ username: 'Ok_User' }, { username: 'Broken_User' }]);
  const serving = rig.panel.intercept;
  rig.panel.intercept = (request) =>
    /broken_user/iu.test(request.path)
      ? { status: 500, body: { detail: 'boom' } }
      : (serving?.(request) ?? null);
  const counts = emptyPanelRequestCounts();
  const { plan, classified } = await rig.plan([], counts);
  expect(classified).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'abcd0551', outcome: 'INVENTORY_INCOMPLETE' }),
      expect.objectContaining({ key: 'abcd0552', outcome: 'INVENTORY_INCOMPLETE' }),
    ]),
  );
  expect(plan.items).toEqual([]);
  expect(listRequests(after())).toBe(0);
  expect(counts.list).toBe(0);
});

it('apply re-reads only the approved names and skips a changed account without writing it', async () => {
  rig = await repairRig(ctx, 'targeted-apply');
  await rig.customer(OWNER);
  const keys = Array.from({ length: 30 }, (_, n) => `abcd${(0x2000 + n).toString(16)}`);
  for (const [n, key] of keys.entries())
    await rig.invoice({ key, owner: OWNER, username: `Many_${n}` });
  await rig.seal();
  await rig.serve(keys.map((_, n) => ({ username: `Many_${n}` })));
  const { plan } = await rig.plan();
  expect(plan.items).toHaveLength(30);
  // 25 of 30 approved; one of those 25 (4 %) changed state: under the 5 % threshold, that
  // item alone is skipped. The five unapproved names are never read.
  await rig.serve(
    keys.map((_, n) => ({ username: `Many_${n}`, ...(n === 0 ? { status: 'disabled' } : {}) })),
  );
  const approved = keys.slice(0, 25);
  const money = await moneySnapshot(rig.db);
  const counts = emptyPanelRequestCounts();
  const run = await rig.apply(plan, approved, { panelRequests: counts });
  expect(run.outcomes.find((row) => row.key === keys[0])?.outcome).toBe('SKIPPED_CHANGED');
  expect(run.outcomes.filter((row) => row.outcome === 'ADOPTED')).toHaveLength(24);
  expect(await services()).toBe(24);
  expect(await moneySnapshot(rig.db)).toEqual(money);
  const asked = new Set(after().map((request) => decodeURIComponent(request.path).toLowerCase()));
  expect(asked).toEqual(new Set(approved.map((_, n) => `/api/user/many_${n}`)));
  expect(counts.list).toBe(0);
  expect(listRequests(after())).toBe(0);
}, 240_000);
