import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleSupportAiSlotRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-slot.repository';
import { createTestContext, tenantA, type TestContext } from './harness';

const scope = { kind: 'INSTALLATION', key: 'installation' } as const;
const leaseMs = 60_000;
const claimant = () => ({ holder: randomUUID(), jobId: randomUUID(), claimToken: randomUUID() });

let context: TestContext;
let first: DrizzleSupportAiSlotRepository;
let second: DrizzleSupportAiSlotRepository;

beforeAll(async () => {
  context = await createTestContext();
  first = new DrizzleSupportAiSlotRepository(context.applicationDatabase.db);
  second = new DrizzleSupportAiSlotRepository(context.applicationDatabase.db);
}, 120_000);
beforeEach(async () => {
  await context.reset();
  // The tenant fixture reset leaves installation tables intact.
  await context.container.database.db.execute(sql`
    DELETE FROM support_ai_slots WHERE scope_kind = 'INSTALLATION' AND scope_key = 'installation'
  `);
});
afterAll(async () => context?.close());

describe('durable support assistant capacity', () => {
  it('lets only one overlapping claim acquire the installation slot', async () => {
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        (index % 2 === 0 ? first : second).acquire(scope, claimant(), 1, leaseMs),
      ),
    );
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    expect(claims.find((claim) => claim !== null)).toMatchObject({ slot: 1 });
  });

  it('fences old attempts even when the new claim is for the same worker and job', async () => {
    const owner = claimant();
    const old = await first.acquire(scope, owner, 1, leaseMs);
    expect(old).not.toBeNull();
    if (old === null) throw new Error('Expected the original claim.');
    await context.container.database.db.execute(sql`
      UPDATE support_ai_slots SET lease_until = statement_timestamp() - interval '1 second'
      WHERE claim_token = ${old.claimToken}
    `);
    expect(await first.renew(old, leaseMs)).toBe(false);
    const next = await second.acquire(scope, { ...owner, claimToken: randomUUID() }, 1, leaseMs);
    expect(next).not.toBeNull();
    if (next === null) throw new Error('Expected the replacement claim.');
    expect(await first.renew(old, leaseMs)).toBe(false);
    expect(await first.release(old)).toBe(false);
    expect(await second.renew(next, leaseMs)).toBe(true);
    expect(await second.release(next)).toBe(true);
    expect(await second.release(next)).toBe(false);
  });

  it('waits for a higher occupied slot to drain when the caller uses a lower cap', async () => {
    const low = await first.acquire(scope, claimant(), 2, leaseMs);
    expect(low?.slot).toBe(1);
    const available = await context.container.database.db.execute(sql`
      SELECT slot, lease_until IS NULL AS free FROM support_ai_slots
      WHERE scope_kind = 'INSTALLATION' AND scope_key = 'installation' ORDER BY slot
    `);
    expect(available.rows).toEqual([
      { slot: 1, free: false },
      { slot: 2, free: true },
    ]);
    const high = await second.acquire(scope, claimant(), 2, leaseMs);
    expect(high?.slot).toBe(2);
    if (low === null || high === null) throw new Error('Expected two claims.');
    expect(await first.release(low)).toBe(true);
    expect(await first.acquire(scope, claimant(), 1, leaseMs)).toBeNull();
    expect(await second.release(high)).toBe(true);
    expect(await first.acquire(scope, claimant(), 1, leaseMs)).toMatchObject({ slot: 1 });
  });

  it('refuses tenant-scoped reads of installation capacity rows', async () => {
    expect(await first.acquire(scope, claimant(), 1, leaseMs)).not.toBeNull();
    await expect(
      withDatabaseScope(tenantA, () =>
        context.applicationDatabase.db.execute(sql`SELECT slot FROM support_ai_slots`),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('keeps the previous migrator’s blanket grant confined to the system path', async () => {
    expect(await first.acquire(scope, claimant(), 1, leaseMs)).not.toBeNull();
    await context.container.database.withClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON support_ai_slots TO nexa_app');
        await client.query('SET LOCAL ROLE nexa_app');
        expect((await client.query('SELECT slot FROM support_ai_slots')).rows).toEqual([]);
        expect((await client.query('DELETE FROM support_ai_slots')).rowCount).toBe(0);

        await client.query('SET LOCAL ROLE nexa_system');
        await client.query(`SELECT set_config('app.system_reason', '', true)`);
        await client.query('SAVEPOINT missing_system_reason');
        await expect(client.query('SELECT slot FROM support_ai_slots')).rejects.toMatchObject({
          code: '42501',
        });
        await client.query('ROLLBACK TO SAVEPOINT missing_system_reason');
        await client.query(
          `SELECT set_config('app.system_reason', 'lease rollback fixture', true)`,
        );
        expect((await client.query('SELECT slot FROM support_ai_slots')).rows).toEqual([
          { slot: 1 },
        ]);
      } finally {
        await client.query('ROLLBACK');
      }
    });
  });
});
