import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { UserId } from '@nexa/contracts';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import { verify } from '../../../apps/api/src/maintenance/legacy-service-repair/verify';
import { createTestContext, type TestContext } from '../../integration/harness';
import { moneySnapshot, repairRig, type Rig } from './rig';
import type { Scenario } from './scenario-inputs';

/**
 * Plan v3 §10.3 `apply-visible`: the authored scenarios, end to end on PostgreSQL and a fake
 * RickPanel. Each owner's My Services list must equal the AUTHORED `expected.visible`, every
 * other customer's list stays empty, and money tables do not move. Scenarios that need a
 * second panel, a pre-existing Nexa row or another tenant are covered by `oracle.test.ts`.
 */
const SELECTED = [
  's01',
  's02',
  's03',
  's05',
  's09',
  's12',
  's18',
  's20',
  's21',
  's22',
  's24',
  's25',
  's37',
];
const DIR = new URL('../../fixtures/mirza-scenarios/', import.meta.url);
const STATE: Record<string, string> = {
  ACTIVE: 'active',
  DISABLED: 'disabled',
  ON_HOLD: 'on_hold',
};
const tehran = (unix: number) => new Date((unix + 12_600) * 1000).toISOString().slice(0, 19);

let ctx: TestContext;
let rig: Rig | undefined;
beforeAll(async () => {
  ctx = await createTestContext({ PANEL_HTTP_ALLOW_LOOPBACK: 'true' });
}, 120_000);
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});
afterAll(async () => ctx?.close());

for (const id of SELECTED) {
  const scenario = JSON.parse(readFileSync(new URL(`${id}.json`, DIR), 'utf8')) as Scenario;
  it(`${scenario.id}: ${scenario.title}`, async () => {
    rig = await repairRig(ctx, id);
    const customers = new Map<string, string>();
    for (const telegram of scenario.nexa.customers)
      customers.set(telegram, await rig.customer(telegram));
    const bystander = await rig.customer('7000000398');
    for (const row of scenario.mirza.invoices) {
      const verdict = scenario.expected.converter?.[row.key];
      await rig.invoice({
        key: row.key,
        owner: row.owner,
        username: row.username,
        status: row.status,
        soldAt: new Date(row.sold_at * 1000).toISOString(),
        code: row.code_panel === null ? null : 'rp1',
        test: row.is_test,
        verdict: verdict === undefined ? null : verdict,
      });
    }
    for (const op of scenario.mirza.service_operations)
      await rig.operation({
        owner: op.owner,
        username: op.username,
        type: op.type,
        at: tehran(op.at),
      });
    await rig.seal();
    await rig.serve(
      scenario.panel.accounts
        .filter((account) => account.panel === 'panel-1')
        .map((account) => ({
          username: account.username,
          status: STATE[account.state] ?? 'active',
          createdAt: account.created_at,
          dataLimit: account.limit_bytes === null ? null : Number(account.limit_bytes),
          usedTraffic: account.used_bytes === null ? 0 : Number(account.used_bytes),
        })),
    );

    const { plan, classified } = await rig.plan();
    for (const [key, want] of Object.entries(scenario.expected.repair)) {
      const got = classified.find((row) => row.key === key)?.outcome;
      if (want.kind === 'PROVEN') expect([want.reason, 'PROVEN'], key).toContain(got);
      else expect(got, key).toBe(want.reason);
    }
    const keys = plan.items.map((item) => item.key);
    const money = await moneySnapshot(rig.db);
    if (keys.length > 0) {
      const applied = await rig.apply(plan, keys);
      expect(applied.outcomes.every((row) => row.outcome === 'ADOPTED')).toBe(true);
      const results = await verify(
        rig.c,
        rig.scope,
        plan,
        sha256(JSON.stringify(plan)),
        'a'.repeat(64),
        keys,
      );
      expect(results.map((row) => row.outcome)).toEqual(keys.map(() => 'VERIFIED'));
    }
    for (const [telegram, customerId] of customers) {
      const page = await rig.c.provisioning.pageForCustomer(rig.scope, customerId as UserId, 1);
      expect(page.items.map((item) => item.providerUsername).sort(), telegram).toEqual(
        scenario.expected.visible[telegram] ?? [],
      );
    }
    const other = await rig.c.provisioning.pageForCustomer(rig.scope, bystander as UserId, 1);
    expect(other.items, 'no restored service is visible to anyone else').toEqual([]);
    expect(await moneySnapshot(rig.db)).toEqual(money);
    const owners = Object.keys(scenario.expected.visible);
    const stray = await rig.db.execute(
      owners.length === 0
        ? sql`SELECT id FROM services WHERE tenant_id = ${rig.t}`
        : sql`SELECT id FROM services WHERE tenant_id = ${rig.t} AND customer_id NOT IN (
                SELECT id FROM customers WHERE tenant_id = ${rig.t} AND telegram_user_id IN (${sql.join(
                  owners.map((owner) => sql`${owner}`),
                  sql`, `,
                )}))`,
    );
    expect(stray.rows).toEqual([]);
  }, 180_000);
}
