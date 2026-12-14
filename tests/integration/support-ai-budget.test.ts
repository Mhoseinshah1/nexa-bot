import { randomUUID } from 'node:crypto';
import {
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  SUPPORT_AI_TECHNICAL_ROUTE_KEY,
  type SupportAiOutcome,
} from '@nexa/contracts';
import { supportAiBudgetDay } from '../../apps/api/src/modules/control/support-ai/application/support-ai-budget.port';
import { SupportAiBudgetAttemptService } from '../../apps/api/src/modules/control/support-ai/application/support-ai-budget-attempt.service';
import {
  SUPPORT_AI_STANDARD_OPENAI_MODEL,
  SUPPORT_AI_TECHNICAL_OPENAI_MODEL,
  SupportAiRuntimeBudget,
} from '../../apps/api/src/modules/control/support-ai/application/support-ai-runtime-budget';
import { DrizzleSupportAiRunRecorder } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai.repository';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleSupportAiBudgetRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-budget.repository';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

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
    await ctx.reset();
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

  it('reserves and settles the actual runtime boundary under updated owner caps', async () => {
    const c = ctx.container;
    const owner = adminActorFor(
      await createAdmin(c, tenantA, {
        username: 'budget-runtime-owner',
        roleKeys: ['owner'],
      }),
    );
    const configure = async (settingKey: string, value: number | boolean) => {
      const current = await c.settingsService.get(tenantA, owner, settingKey);
      await c.settingsService.set(tenantA, owner, {
        key: settingKey,
        value,
        expectedVersion: current.version,
        idempotencyKey: randomUUID(),
      });
    };
    const model = 'gpt-4.1-2025-04-14';
    const price = randomUUID();
    const insertPrice = () =>
      c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${price}, 'OPENAI', ${model}, '2026-01-01', 1000, 1000)
    `);
    let now = new Date(Date.UTC(2026, 11, 9, 12, 0, 0));
    const clock = { now: () => now };
    const recorder = new DrizzleSupportAiRunRecorder(ctx.applicationDatabase.db);
    let priceQueries = 0;
    let afterPriceWait: (() => void) | undefined;
    const makeBudget = (generationPolicy: 'ALL' | 'AUTOMATIC') =>
      new SupportAiRuntimeBudget({
        installation: () => tenantA.tenantId,
        generationPolicy,
        policy: repo,
        tenants: c.tenants,
        settings: c.settingsResolver,
        prices: {
          async runtimeBudgetPrice(...args) {
            const quote = await recorder.runtimeBudgetPrice(...args);
            priceQueries += 1;
            if (priceQueries === 2) afterPriceWait?.();
            return quote;
          },
        },
        attempts: new SupportAiBudgetAttemptService(repo, clock),
        clock,
        ids: c.ids,
      });
    const budget = makeBudget('AUTOMATIC');
    const strict = makeBudget('ALL');
    const completed = async (): Promise<SupportAiOutcome> => ({
      outcome: 'OK',
      model,
      output: {},
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    const deadline = () => new Date(now.getTime() + 60_000);
    const step = { provider: 'OPENAI', model } as const;
    const mustNotInvoke = async (): Promise<never> => {
      throw new Error('An unpriced generation reached the provider');
    };
    expect(await strict.run(tenantA, step, deadline(), async () => true, mustNotInvoke)).toEqual({
      kind: 'PRICE_MISSING',
    });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${model}, '2025-01-01', 0, 0)
    `);
    expect(await strict.run(tenantA, step, deadline(), async () => true, mustNotInvoke)).toEqual({
      kind: 'PRICE_MISSING',
    });
    expect(await budget.run(tenantA, step, deadline(), async () => true, completed)).toMatchObject({
      kind: 'COMPLETED',
    });
    expect(
      await budget.run(tenantA, step, deadline(), async () => true, completed, { automatic: true }),
    ).toEqual({ kind: 'PRICE_MISSING' });
    expect(
      await budget.run(tenantA, step, deadline(), async () => true, completed, { media: true }),
    ).toEqual({ kind: 'PRICE_MISSING' });
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.required, true);
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 10_000);
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.month, 10_000);
    let calls = 0;
    const invoke = async (): Promise<SupportAiOutcome> => {
      calls += 1;
      expect(
        (await c.database.db.execute(sql`SELECT state FROM support_ai_budget_reservations`)).rows,
      ).toEqual([{ state: 'RESERVED' }]);
      return { outcome: 'OK', model, output: {}, usage: { inputTokens: 10, outputTokens: 10 } };
    };
    const run = (requested = model, authorize = async () => true) =>
      budget.run(tenantA, { provider: 'OPENAI', model: requested }, deadline(), authorize, invoke);
    expect(
      await withDatabaseScope(tenantB, () =>
        budget.run(tenantB, step, deadline(), async () => true, completed),
      ),
    ).toEqual({ kind: 'PRICE_MISSING' });
    expect(await run()).toEqual({ kind: 'PRICE_MISSING' });
    expect(await budget.generationReadiness(tenantA, step)).toBe('PRICE_UNVERIFIED');
    expect(calls).toBe(0);
    await insertPrice();
    expect(await budget.generationReadiness(tenantA, step)).toBe('READY');
    expect(await budget.reviewedImageReady(tenantA, step)).toBe(true);
    expect(await budget.reviewedImageReady(tenantA, { ...step, model: 'gpt-unreviewed' })).toBe(
      false,
    );
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 0);
    expect(await budget.generationReadiness(tenantA, step)).toBe('BUDGET_UNAVAILABLE');
    expect(await strict.run(tenantA, step, deadline(), async () => true, mustNotInvoke)).toEqual({
      kind: 'EXHAUSTED',
    });
    expect(await budget.reviewedImageReady(tenantA, step)).toBe(false);
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 10_000);
    expect(
      (await c.database.db.execute(sql`SELECT id FROM support_ai_budget_reservations`)).rows,
    ).toEqual([]);
    expect(await run('gpt-unreviewed')).toEqual({ kind: 'PRICE_MISSING' });
    expect(await strict.run(tenantA, step, deadline(), async () => true, invoke)).toMatchObject({
      kind: 'COMPLETED',
    });
    expect(calls).toBe(1);
    expect(
      (
        await c.database.db.execute(
          sql`SELECT state, charged_micros::int AS charge FROM support_ai_budget_reservations`,
        )
      ).rows,
    ).toEqual([{ state: 'SETTLED', charge: 1 }]);
    const nextMinute = new Date(now.getTime() + 1_000);
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${model}, ${nextMinute.toISOString()}, 2000, 1000)
    `);
    expect(
      await run(model, async () => {
        now = nextMinute;
        return true;
      }),
    ).toEqual({ kind: 'EXPIRED' });
    expect(calls).toBe(1);
    expect(
      (
        await c.database.db.execute(sql`SELECT count(*)::int AS count
        FROM support_ai_budget_reservations WHERE state = 'RELEASED'`)
      ).rows,
    ).toEqual([{ count: 1 }]);
    let stillAllowed = true;
    priceQueries = 0;
    afterPriceWait = () => {
      stillAllowed = false;
    };
    expect(await run(model, async () => stillAllowed)).toEqual({ kind: 'EXPIRED' });
    expect(stillAllowed).toBe(false);
    expect(calls).toBe(1);
    afterPriceWait = undefined;
    now = new Date(Date.UTC(2026, 11, 9, 20, 29, 59));
    expect(
      await run(model, async () => {
        now = new Date(now.getTime() + 1_000);
        return true;
      }),
    ).toEqual({ kind: 'EXPIRED' });
    expect(calls).toBe(1);
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 0);
    expect(await run()).toEqual({ kind: 'EXHAUSTED' });
    expect(calls).toBe(1);

    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 10_000);
    const technicalStep = { provider: 'OPENAI', model: SUPPORT_AI_TECHNICAL_OPENAI_MODEL } as const;
    const completeTechnical = async (): Promise<SupportAiOutcome> => ({
      outcome: 'OK',
      model: technicalStep.model,
      output: {},
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    const technical = (invoke = completeTechnical, authorize = async () => true) =>
      budget.run(tenantA, technicalStep, deadline(), authorize, invoke, {
        automatic: true,
        technical: true,
      });
    const standard = () =>
      budget.run(
        tenantA,
        { provider: 'OPENAI', model: SUPPORT_AI_STANDARD_OPENAI_MODEL },
        deadline(),
        async () => true,
        completeTechnical,
        { automatic: true },
      );
    const configured = (model: string, automatic = false) =>
      budget.run(
        tenantA,
        { provider: 'OPENAI', model },
        deadline(),
        async () => true,
        async () => ({
          outcome: 'OK',
          model,
          output: {},
          usage: { inputTokens: 10, outputTokens: 10 },
        }),
        { automatic },
      );
    expect(await technical()).toEqual({ kind: 'PRICE_MISSING' });
    await configure(SUPPORT_AI_TECHNICAL_ROUTE_KEY, true);
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million,
         long_prompt_threshold, long_input_micros_per_million, long_output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${technicalStep.model}, '2026-03-20', 0, 0, 272000, 0, 0),
             (${randomUUID()}, 'OPENAI', ${SUPPORT_AI_STANDARD_OPENAI_MODEL}, '2026-03-20', 0, 0, NULL, NULL, NULL)
    `);
    expect(await technical()).toEqual({ kind: 'PRICE_MISSING' });
    expect(await standard()).toEqual({ kind: 'PRICE_MISSING' });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million,
         cached_input_micros_per_million, long_prompt_threshold, long_input_micros_per_million,
         long_output_micros_per_million, long_cached_input_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${technicalStep.model}, '2026-03-21', 1000, 1000, 0, 272000, 2000, 1500, 0),
             (${randomUUID()}, 'OPENAI', ${SUPPORT_AI_STANDARD_OPENAI_MODEL}, '2026-03-21', 1000, 1000, 0, NULL, NULL, NULL, NULL)
    `);
    expect(await technical()).toEqual({ kind: 'PRICE_MISSING' });
    expect(await standard()).toEqual({ kind: 'PRICE_MISSING' });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million,
         long_prompt_threshold, long_input_micros_per_million, long_output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${SUPPORT_AI_STANDARD_OPENAI_MODEL}, '2026-03-22', 1000, 1000, 272000, 0, 0)
    `);
    expect(await standard()).toEqual({ kind: 'PRICE_MISSING' });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${technicalStep.model}, '2026-04-01', 1000, 1000)
    `);
    expect(await technical()).toEqual({ kind: 'PRICE_MISSING' });
    expect(await configured(technicalStep.model)).toEqual({ kind: 'PRICE_MISSING' });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million,
         long_prompt_threshold, long_input_micros_per_million, long_output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${technicalStep.model}, '2026-05-01', 1000, 1000, 272000, 2000, 1500)
    `);
    expect(await technical()).toEqual({ kind: 'EXHAUSTED' });
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.technicalDay, 3_000);
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = technical(async () => {
      signalStarted();
      await finished;
      return completeTechnical();
    });
    await Promise.race([
      started,
      first.then((result) => {
        throw new Error(result.kind);
      }),
    ]);
    try {
      await expect(technical()).resolves.toEqual({ kind: 'EXHAUSTED' });
    } finally {
      finish();
    }
    await expect(first).resolves.toMatchObject({ kind: 'COMPLETED' });
    const nowDay = await repo.tenantTotals(tenantA, now);
    expect(nowDay?.technicalDay).toMatchObject({
      configuredCapMicros: '3000',
      reservedMicros: '0',
    });
    expect(
      (
        await c.database.db.execute(sql`
        SELECT DISTINCT state FROM support_ai_budget_reservations WHERE technical IS TRUE
      `)
      ).rows,
    ).toEqual([{ state: 'SETTLED' }]);
    await expect(
      technical(completeTechnical, async () => {
        await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.technicalDay, 0);
        return true;
      }),
    ).resolves.toEqual({ kind: 'EXPIRED' });
    expect((await repo.tenantTotals(tenantA, now))?.technicalDay?.reservedMicros).toBe('0');
    await configure(SUPPORT_AI_TECHNICAL_ROUTE_KEY, false);
    expect(await technical()).toEqual({ kind: 'PRICE_MISSING' });
    expect(await configured(SUPPORT_AI_STANDARD_OPENAI_MODEL)).toEqual({ kind: 'PRICE_MISSING' });
    await c.database.db.execute(sql`
      INSERT INTO support_ai_model_prices
        (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
      VALUES (${randomUUID()}, 'OPENAI', ${SUPPORT_AI_STANDARD_OPENAI_MODEL}, '2026-05-01', 1000, 1000)
    `);
    for (const pinned of [SUPPORT_AI_STANDARD_OPENAI_MODEL, technicalStep.model]) {
      expect(await configured(pinned, true)).toEqual({ kind: 'PRICE_MISSING' });
      expect(await configured(pinned)).toMatchObject({ kind: 'COMPLETED' });
    }
    expect(
      (
        await c.database.db.execute(sql`
        SELECT p.model, r.state, r.charged_micros::int AS charge
        FROM support_ai_budget_reservations r
        JOIN support_ai_model_prices p ON p.id = r.price_id
        WHERE r.technical IS NOT TRUE AND p.model IN (${SUPPORT_AI_STANDARD_OPENAI_MODEL}, ${technicalStep.model})
        ORDER BY p.model`)
      ).rows,
    ).toEqual([
      { model: technicalStep.model, state: 'SETTLED', charge: 1 },
      { model: SUPPORT_AI_STANDARD_OPENAI_MODEL, state: 'SETTLED', charge: 1 },
    ]);
    await configure(SUPPORT_AI_BUDGET_SETTING_KEYS.day, 0);
    expect(await configured(technicalStep.model)).toEqual({ kind: 'EXHAUSTED' });
  });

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
  it('reports the current tenant caps, retained estimates and reservations without installation or foreign totals', async () => {
    const c = ctx.container;
    const owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'budget-analytics-owner', roleKeys: ['owner'] }),
    );
    const tenant = await c.tenants.findById(tenantA.tenantId);
    expect(tenant).not.toBeNull();
    const localDay = supportAiBudgetDay(c.clock.now(), tenant!.displayTimezone);
    const localMonth = localDay.slice(0, 7) + '-01';
    const tenantOther = await c.tenants.findById(tenantB.tenantId);
    expect(tenantOther).not.toBeNull();
    const otherDay = supportAiBudgetDay(c.clock.now(), tenantOther!.displayTimezone);
    const estimate = { ...admission(), tenantLocalDay: localDay, installationLocalDay: localDay };
    expect(await repo.reserve(tenantA, estimate)).toBe('RESERVED');
    expect(await repo.settle(tenantA, estimate.id, { state: 'UNCERTAIN' })).toMatchObject({
      chargedMicros: 10n,
    });
    expect(
      await repo.reserve(tenantA, { ...estimate, id: randomUUID(), reservedMicros: 17n }),
    ).toBe('RESERVED');
    expect(
      await repo.reserve(tenantB, {
        ...estimate,
        tenantLocalDay: otherDay,
        id: randomUUID(),
        reservedMicros: 61n,
      }),
    ).toBe('RESERVED');
    const day = SUPPORT_AI_BUDGET_SETTING_KEYS.day;
    const before = await c.settingsService.get(tenantA, owner, day);
    await c.settingsService.set(tenantA, owner, {
      key: day,
      value: 300,
      expectedVersion: before.version,
      idempotencyKey: randomUUID(),
    });
    const result = await c.supportAnalytics.analytics(tenantA, owner, { range: 'YESTERDAY' });
    expect(result.budget?.timezone).toBe(tenant!.displayTimezone);
    expect(result.budget?.periods).toEqual([
      {
        cadence: 'DAY',
        startsOn: localDay,
        configuredCapMicros: '300',
        countedSpendMicros: '10',
        reservedMicros: '17',
      },
      {
        cadence: 'MONTH',
        startsOn: localMonth,
        configuredCapMicros: expect.stringMatching(/^\d+$/u),
        countedSpendMicros: '10',
        reservedMicros: '17',
      },
    ]);
    const otherOwner = adminActorFor(
      await createAdmin(c, tenantB, {
        username: 'other-budget-analytics-owner',
        roleKeys: ['owner'],
      }),
    );
    const other = await c.supportAnalytics.analytics(tenantB, otherOwner, { range: 'TODAY' });
    expect(other.budget?.periods[1]).toMatchObject({
      countedSpendMicros: '0',
      reservedMicros: '61',
    });
    expect(JSON.stringify(result.budget)).not.toContain(tenantB.tenantId);
    expect(
      await withDatabaseScope(tenantA, () =>
        ctx.applicationDatabase.db.execute(sql`SELECT scope_key FROM support_ai_budget_periods`),
      ),
    ).toMatchObject({ rows: [] });
  });
});
