import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleSupportAiBudgetRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-budget.repository';
import { createTestContext, tenantA, tenantB, type TestContext } from './harness';

describe('Support AI cost reservations', () => {
  let ctx: TestContext;
  let repo: DrizzleSupportAiBudgetRepository;
  const priceId = randomUUID();
  const caps = {
    installationMonth: 10_000n,
    installationDay: 10_000n,
    tenantMonth: 10_000n,
    tenantDay: 100n,
  };
  const admission = () => ({
    id: randomUUID(),
    priceId,
    installationLocalDay: '2026-12-08',
    tenantLocalDay: '2026-12-09',
    expiresAt: new Date(Date.now() + 120_000),
    reservedMicros: 10n,
    initialCaps: caps,
  });

  beforeAll(async () => {
    ctx = await createTestContext();
    repo = new DrizzleSupportAiBudgetRepository(ctx.applicationDatabase.db);
    await ctx.container.database.db.execute(sql`
      INSERT INTO support_ai_model_prices (
        id, provider, model, effective_from, input_micros_per_million, output_micros_per_million
      ) VALUES (${priceId}, 'OPENAI', ${`synthetic-${priceId}`}, '2026-01-01', 1000, 1000)
    `);
  }, 120_000);

  beforeEach(async () => {
    await ctx.container.database.db.execute(sql`DELETE FROM support_ai_budget_reservations`);
    await ctx.container.database.db.execute(sql`DELETE FROM support_ai_budget_periods`);
    await ctx.container.database.db.execute(sql`DELETE FROM support_ai_budget_control`);
  });
  afterAll(async () => ctx?.close());

  it('admits exactly ten overlapping requests and rolls back all four counters on refusal', async () => {
    const jobs = Array.from({ length: 20 }, admission);
    const results = await Promise.all(jobs.map((job) => repo.reserve(tenantA, job)));
    expect(results.filter((result) => result === 'RESERVED')).toHaveLength(10);
    expect(results.filter((result) => result === 'EXHAUSTED')).toHaveLength(10);
    const periods = await ctx.container.database.db.execute(sql`
      SELECT reserved_micros::text FROM support_ai_budget_periods
    `);
    expect(periods.rows).toEqual(Array.from({ length: 4 }, () => ({ reserved_micros: '100' })));
    const reservations = await ctx.container.database.db.execute(sql`
      SELECT count(*)::int AS count FROM support_ai_budget_reservations
    `);
    expect(reservations.rows).toEqual([{ count: 10 }]);
    const admitted = jobs[results.indexOf('RESERVED')]!;
    expect(await repo.reserve(tenantA, admitted)).toBe('DUPLICATE');
  });

  it('never uses an unconfigured scope and preserves its previous counters', async () => {
    const db = ctx.container.database.db;
    const unconfigured = { ...caps, tenantDay: null, tenantMonth: null };
    expect(await repo.reserve(tenantA, { ...admission(), initialCaps: unconfigured })).toBe(
      'CAPS_UNCONFIGURED',
    );
    expect((await db.execute(sql`SELECT * FROM support_ai_budget_periods`)).rows).toHaveLength(0);
    const first = admission();
    expect(await repo.reserve(tenantA, first)).toBe('RESERVED');
    await db.execute(sql`
      UPDATE support_ai_budget_periods
      SET cap_micros = NULL
      WHERE scope_key = ${tenantA.tenantId}
    `);
    // The caller's previously supplied caps cannot resurrect a removed stored cap.
    expect(await repo.admitAttempt(tenantA, admission())).toEqual({ kind: 'CAPS_UNCONFIGURED' });
    const periods = await db.execute(
      sql`SELECT reserved_micros::int AS reserved FROM support_ai_budget_periods`,
    );
    expect(periods.rows).toEqual(Array.from({ length: 4 }, () => ({ reserved: 10 })));
    expect((await db.execute(sql`SELECT id FROM support_ai_budget_reservations`)).rows).toEqual([
      { id: first.id },
    ]);
  });

  it('shares an installation limit across tenants and keeps settlement per tenant', async () => {
    const one = { ...admission(), initialCaps: { ...caps, installationDay: 10n } };
    const held = await repo.admitAttempt(tenantA, one);
    if (held.kind !== 'RESERVED') throw new Error('Expected the installation period reservation.');
    expect(await repo.reserve(tenantB, admission())).toBe('EXHAUSTED');
    expect(await repo.settle(tenantB, one.id, { state: 'SETTLED', actualMicros: 0n })).toBeNull();
    await held.abandonBeforeEgress();
    expect(await repo.reserve(tenantB, admission())).toBe('RESERVED');
  });

  it('preserves actual excess, reconciles a late receipt and settles the original days', async () => {
    const yesterday = admission();
    expect(await repo.reserve(tenantA, yesterday)).toBe('RESERVED');
    const today = {
      ...admission(),
      installationLocalDay: '2026-12-09',
      tenantLocalDay: '2026-12-10',
    };
    expect(await repo.reserve(tenantA, today)).toBe('RESERVED');
    await ctx.container.database.db.execute(sql`
      UPDATE support_ai_budget_reservations SET expires_at = now() - interval '1 second'
      WHERE id = ${yesterday.id}
    `);
    expect(await repo.settleNextExpired()).toBe(true);
    expect(await repo.settleNextExpired()).toBe(false);
    expect(
      await repo.settle(tenantA, yesterday.id, { state: 'SETTLED', actualMicros: 111n }),
    ).toEqual({
      chargedMicros: 111n,
      overageMicros: 101n,
    });
    expect(
      await repo.settle(tenantA, yesterday.id, { state: 'SETTLED', actualMicros: 111n }),
    ).toBeNull();
    expect(await repo.reserve(tenantA, { ...yesterday, id: randomUUID() })).toBe(
      'RECONCILIATION_REQUIRED',
    );
    expect(
      await repo.reserve(tenantB, {
        ...admission(),
        installationLocalDay: '2027-01-01',
        tenantLocalDay: '2027-01-01',
      }),
    ).toBe('RECONCILIATION_REQUIRED');
    const counters = await ctx.container.database.db.execute(sql`
      SELECT period_start::text, spent_micros::text, reserved_micros::text FROM support_ai_budget_periods
      WHERE scope_key = ${tenantA.tenantId} AND cadence = 'DAY' ORDER BY period_start
    `);
    expect(counters.rows).toEqual([
      { period_start: '2026-12-09', spent_micros: '111', reserved_micros: '0' },
      { period_start: '2026-12-10', spent_micros: '0', reserved_micros: '10' },
    ]);
  });

  it('releases a swept pre-egress reservation exactly once and never releases an invoked attempt', async () => {
    const db = ctx.container.database.db;
    const expired = new Date(Date.now() - 1_000);
    const neverSent = { ...admission(), expiresAt: expired };
    const sent = { ...admission(), expiresAt: expired };
    const mutableAdmission = { ...neverSent };
    const held = await repo.admitAttempt(tenantA, mutableAdmission);
    const active = await repo.admitAttempt(tenantA, sent);
    if (held.kind !== 'RESERVED' || active.kind !== 'RESERVED')
      throw new Error('Expected both reservations to be admitted.');
    expect(active.beginEgress()).toBe(true);
    // Exercise the runtime boundary through the shape an untyped caller could pass.
    const invalidRelease = { state: 'RELEASED' } as unknown as Parameters<typeof repo.settle>[2];
    // Both attempts have the same expiry. An abandonment handle must retain its original ID.
    mutableAdmission.id = sent.id;
    expect(await repo.settle(tenantA, sent.id, invalidRelease)).toBeNull();
    expect(await repo.settleNextExpired()).toBe(true);
    expect(await repo.settleNextExpired()).toBe(true);
    expect(await repo.settle(tenantA, sent.id, invalidRelease)).toBeNull();
    await active.abandonBeforeEgress();
    await Promise.all([held.abandonBeforeEgress(), held.abandonBeforeEgress()]);
    expect(held.beginEgress()).toBe(false);
    expect(active.beginEgress()).toBe(false);
    const state = await db.execute(sql`
      SELECT id, state, charged_micros::int AS charge FROM support_ai_budget_reservations
      ORDER BY state
    `);
    expect(state.rows).toEqual([
      { id: neverSent.id, state: 'RELEASED', charge: 0 },
      { id: sent.id, state: 'UNCERTAIN', charge: 10 },
    ]);
    const totals = await db.execute(sql`
      SELECT spent_micros::int AS spent, reserved_micros::int AS reserved
      FROM support_ai_budget_periods
    `);
    expect(totals.rows).toEqual(Array.from({ length: 4 }, () => ({ spent: 10, reserved: 0 })));
  });

  it('keeps installation counters and live reservations out of the tenant RLS path', async () => {
    const reserved = admission();
    expect(await repo.reserve(tenantA, reserved)).toBe('RESERVED');
    for (const scope of [tenantA, tenantB]) {
      const masked = await withDatabaseScope(scope, () =>
        ctx.applicationDatabase.db.execute(sql`
        SELECT 'period' FROM support_ai_budget_periods
        UNION ALL SELECT 'control' FROM support_ai_budget_control
        UNION ALL SELECT 'reservation' FROM support_ai_budget_reservations
      `),
      );
      expect(masked.rows).toEqual([]);
    }
    const rewritten = await withDatabaseScope(tenantA, () =>
      ctx.applicationDatabase.db.execute(sql`
        UPDATE support_ai_budget_reservations SET reserved_micros = 0
        WHERE id = ${reserved.id} RETURNING id
      `),
    );
    expect(rewritten.rows).toEqual([]);
    await expect(
      withDatabaseScope(tenantA, () =>
        ctx.applicationDatabase.db.execute(sql`
          INSERT INTO support_ai_budget_reservations (
            id, tenant_id, price_id, installation_local_day, tenant_local_day, reserved_micros, expires_at
          ) VALUES (${randomUUID()}, ${tenantA.tenantId}, ${priceId}, '2026-12-08', '2026-12-09', 10, now())
        `),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(
      withDatabaseScope(tenantB, () =>
        ctx.applicationDatabase.db.execute(sql`
        INSERT INTO support_ai_budget_periods (scope_key, cadence, period_start)
        VALUES ('installation', 'DAY', '2026-12-01')
      `),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});
