import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  PLATFORM_ERROR_CODES,
  SUPPORT_AI_BUDGET_SETTING_KEYS,
  SUPPORT_AI_CREDENTIAL_REJECTED_CODE,
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_DEFAULT_CONFIG,
  SUPPORT_AI_RETIRED_MAX_CONSECUTIVE_REPLIES_DEFAULT,
  isNexaError,
  type ActorContext,
  type SupportAiConfigInput,
  type SupportAiOutcome,
  type SupportAiProvider,
} from '@nexa/contracts';
import { SupportAiConfigService } from '../../apps/api/src/modules/control/support-ai/application/support-ai-config.service';
import { SupportAiChain } from '../../apps/api/src/modules/control/support-ai/application/support-ai-chain';
import { SupportAiBudgetAttemptService } from '../../apps/api/src/modules/control/support-ai/application/support-ai-budget-attempt.service';
import {
  SUPPORT_AI_STANDARD_OPENAI_MODEL,
  SupportAiRuntimeBudget,
} from '../../apps/api/src/modules/control/support-ai/application/support-ai-runtime-budget';
import { OpenAiAdapter } from '../../apps/api/src/infrastructure/ai/openai-adapter';
import { ZaiAdapter } from '../../apps/api/src/infrastructure/ai/zai-adapter';
import type {
  SupportAiAdapter,
  SupportAiRequest,
} from '../../apps/api/src/modules/control/support-ai/application/ports';
import { minimiseProviderText } from '../../apps/api/src/modules/control/support-ai/domain/provider-egress';
import { capabilityTestRequest } from '../../apps/api/src/modules/control/support-ai/application/capability-test';
import {
  DrizzleSupportAiConfigRepository,
  DrizzleSupportAiCredentialStore,
  DrizzleSupportAiRunRecorder,
} from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai.repository';
import { DrizzleSupportAiPriceRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-price.repository';
import { DrizzleSupportAiBudgetRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-budget.repository';
import { DrizzleSupportAnalyticsReader } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-analytics.reader';
import { DrizzleOperationalConditionReader } from '../../apps/api/src/modules/platform/opslog/infrastructure/drizzle-operational-event.reader';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';

/**
 * TB4 — the support AI's configuration and keys against a real database (ADR-0034 §8).
 *
 * What runs for real: the default (OFF, no row), the permission split (configure HIGH;
 * ENTERING automatic replies CRITICAL), optimistic versioning, the one-way key, the CHECK
 * constraints, and the credential alert's transitions.
 */

// Synthetic fixture consumed only by the stub adapter in this test suite.
const KEY = 'nexa-test-fixture-provider-key';

class ScriptedAdapter implements SupportAiAdapter {
  readonly capabilities = {
    structuredOutput: true,
    vision: false,
    maxImageBytes: 0,
    imageMediaTypes: [],
  };
  next: SupportAiOutcome = {
    outcome: 'OK',
    output: {},
    usage: { inputTokens: null, outputTokens: null },
    model: 'm',
  };
  seenKeys: string[] = [];
  generateCalls = 0;
  /** What `generate` was asked, request by request (the capability test reads these). */
  requests: SupportAiRequest[] = [];
  /** `generate`'s own answers, in order; when empty it answers `next`. */
  generated: SupportAiOutcome[] = [];
  /** Runs while the "provider" is answering, i.e. outside any transaction, mid-call. */
  during: (() => Promise<void>) | null = null;
  constructor(readonly provider: SupportAiProvider) {}
  async generate(_credential: unknown, request: SupportAiRequest) {
    this.generateCalls += 1;
    this.requests.push(request);
    if (this.during !== null) await this.during();
    return this.generated.shift() ?? this.next;
  }
  async testConnection(credential: { apiKey: string }) {
    this.seenKeys.push(credential.apiKey);
    return this.next;
  }
}

/** A decision the parser accepts: what a capable model answers the synthetic conversation. */
const DECISION = {
  decision: 'REPLY',
  replyText: 'لطفاً برنامه را ببندید و دوباره وصل شوید.',
  topic: 'CONNECTION_TROUBLESHOOTING',
  confidence: 'HIGH',
  factRefs: [],
  knowledgeRefs: ['K1'],
  ticketAction: 'NONE',
  summary: 'مشتری نمی‌تواند وصل شود.',
  intent: 'رفع مشکل اتصال',
};
const decided = (output: unknown = DECISION): Extract<SupportAiOutcome, { outcome: 'OK' }> => ({
  outcome: 'OK',
  output,
  usage: { inputTokens: 900, outputTokens: 120 },
  model: 'gpt-5.5',
});

describe('the support AI configuration (TB4)', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let service: SupportAiConfigService;
  /** `service.test` without the cooldown's aging. */
  let testNow: SupportAiConfigService['test'];
  let openai: ScriptedAdapter;
  let store: DrizzleSupportAiCredentialStore;
  let adapters: Map<SupportAiProvider, SupportAiAdapter>;
  let chain: (clock?: { now: () => Date }) => SupportAiChain;
  let keySeq = 0;
  const key = (label: string) => `${label}-${Date.now()}-${(keySeq += 1)}`;

  const assist = (overrides: Partial<SupportAiConfigInput> = {}): SupportAiConfigInput => ({
    ...SUPPORT_AI_DEFAULT_CONFIG,
    mode: 'ASSIST_ONLY',
    primary: { provider: 'OPENAI', model: 'gpt-5.5' },
    ...overrides,
  });

  function configService(budget?: SupportAiRuntimeBudget): SupportAiConfigService {
    const c = ctx.container;
    return new SupportAiConfigService({
      ...(budget === undefined ? {} : { budget }),
      configs: new DrizzleSupportAiConfigRepository(c.database.db),
      credentials: store,
      runs: new DrizzleSupportAiRunRecorder(c.database.db),
      adapters,
      guard: c.guard,
      uow: c.uow,
      audit: c.audit,
      opsLog: c.opsLogWriter,
      sessions: c.sessions,
      idempotency: c.idempotency,
      scopeActivity: c.tenants,
      conditions: new DrizzleOperationalConditionReader(c.database.db),
      clock: c.clock,
      ids: c.ids,
    });
  }

  beforeEach(async () => {
    ctx ??= await createTestContext();
    await ctx.reset();
    const c = ctx.container;
    owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'owner', roleKeys: ['owner'] }),
    );
    openai = new ScriptedAdapter('OPENAI');
    store = new DrizzleSupportAiCredentialStore(c.database.db, c.cipher, () => c.ids.uuid());
    adapters = new Map<SupportAiProvider, SupportAiAdapter>([
      ['OPENAI', openai],
      ['ANTHROPIC', new ScriptedAdapter('ANTHROPIC')],
      ['ZAI', new ScriptedAdapter('ZAI')],
    ]);
    const conditions = new DrizzleOperationalConditionReader(c.database.db);
    chain = (clock = c.clock) =>
      new SupportAiChain({
        adapters,
        credentials: store,
        configs: new DrizzleSupportAiConfigRepository(c.database.db),
        runs: new DrizzleSupportAiRunRecorder(c.database.db),
        conditions,
        opsLog: c.opsLogWriter,
        clock,
        ids: c.ids,
      });
    service = configService();
    // The 30-second test cooldown is its own test below. Every other test here presses
    // «آزمون اتصال» as if the previous test were a minute old.
    testNow = service.test.bind(service);
    service.test = async (...args) => {
      await c.database.db.execute(
        sql`UPDATE support_ai_provider_credentials
               SET last_tested_at = last_tested_at - interval '1 minute'
             WHERE last_tested_at IS NOT NULL`,
      );
      return testNow(...args);
    };
  });

  afterAll(async () => {
    await ctx?.close();
  });

  describe('capability tests under enforced generation budgets', () => {
    const model = 'gpt-4.1-2025-04-14';
    const pricedModels = [model, SUPPORT_AI_STANDARD_OPENAI_MODEL];
    const reservations = () =>
      ctx.container.database.db.execute(sql`
        SELECT state, charged_micros::int AS charge FROM support_ai_budget_reservations
      `);
    const report = () => {
      const { clock, database } = ctx.container;
      const now = clock.now().getTime();
      return new DrizzleSupportAnalyticsReader(database.db).read(tenantA, {
        start: new Date(now - 3_600_000),
        end: new Date(now + 1_000),
      });
    };
    const recordHistoricalProbe = (marker: false | null, probeModel = model) => {
      const c = ctx.container;
      return c.database.db.execute(sql`
        INSERT INTO support_ai_runs (
          id, tenant_id, operation, provider, model, attempt_index, latency_ms, outcome,
          channel, usage_source, unbilled_model_lookup, created_at
        ) VALUES (
          ${c.ids.uuid()}, ${tenantA.tenantId}, 'CONNECTION_TEST', 'OPENAI', ${probeModel}, 0, 0,
          'TEMPORARY', 'PROBE', 'UNKNOWN', ${marker}, ${c.clock.now().toISOString()}
        )
      `);
    };

    beforeEach(async () => {
      const c = ctx.container;
      await c.database.db.execute(sql`DELETE FROM support_ai_budget_reservations`);
      await c.database.db.execute(sql`DELETE FROM support_ai_budget_periods`);
      await c.database.db.execute(sql`DELETE FROM support_ai_budget_control`);
      for (const [settingKey, value] of [
        [SUPPORT_AI_BUDGET_SETTING_KEYS.required, true],
        [SUPPORT_AI_BUDGET_SETTING_KEYS.day, 2_000],
        [SUPPORT_AI_BUDGET_SETTING_KEYS.month, 10_000],
      ] as const) {
        const current = await c.settingsService.get(tenantA, owner, settingKey);
        await c.settingsService.set(tenantA, owner, {
          key: settingKey,
          value,
          expectedVersion: current.version,
          idempotencyKey: key('budget-setting'),
        });
      }
      const repository = new DrizzleSupportAiBudgetRepository(c.database.db);
      service = configService(
        new SupportAiRuntimeBudget({
          installation: () => tenantA.tenantId,
          generationPolicy: 'AUTOMATIC',
          policy: repository,
          tenants: c.tenants,
          settings: c.settingsResolver,
          prices: new DrizzleSupportAiRunRecorder(c.database.db),
          attempts: new SupportAiBudgetAttemptService(repository, c.clock),
          clock: c.clock,
          ids: c.ids,
        }),
      );
    });

    it.each(pricedModels)('%s uses one reservation and one unbilled GET', async (model) => {
      const c = ctx.container;
      const effectiveFrom = new Date(c.clock.now().getTime() - 1).toISOString();
      await c.database.db.execute(sql`
        INSERT INTO support_ai_model_prices
          (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
        VALUES (${c.ids.uuid()}, 'OPENAI', ${model}, ${effectiveFrom}, 1000, 1000)
      `);
      const ledgerAtDispatch: unknown[] = [];
      const fetch = vi.fn(async (_url: string, request: RequestInit) => {
        ledgerAtDispatch.push((await reservations()).rows);
        return request.method === 'GET'
          ? Response.json({ id: model })
          : Response.json({
              model,
              choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(DECISION) } }],
              usage: { prompt_tokens: 900, completion_tokens: 120 },
            });
      });
      adapters.set('OPENAI', new OpenAiAdapter({ fetch }));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('credential'),
        apiKey: KEY,
      });

      const result = await service.test(tenantA, owner, 'OPENAI', {
        model,
        idempotencyKey: key('probe'),
      });
      expect(result.outcome).toBe('OK');
      expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'POST']);
      expect(ledgerAtDispatch).toEqual([[], [{ state: 'RESERVED', charge: null }]]);
      expect((await reservations()).rows).toEqual([{ state: 'SETTLED', charge: 2 }]);

      const { rows } = await c.database.db.execute(sql`
        SELECT input_tokens, output_tokens, usage_source, est_cost_micros::int AS cost,
          price_id IS NOT NULL AS has_price, unbilled_model_lookup
        FROM support_ai_runs
        WHERE channel = 'PROBE'
        ORDER BY input_tokens NULLS FIRST
      `);
      expect(rows).toEqual([
        {
          input_tokens: null,
          output_tokens: null,
          usage_source: null,
          cost: null,
          has_price: false,
          unbilled_model_lookup: true,
        },
        {
          input_tokens: 900,
          output_tokens: 120,
          usage_source: 'REPORTED',
          cost: 2,
          has_price: true,
          unbilled_model_lookup: null,
        },
      ]);
      await expect(
        c.database.db.execute(sql`
          UPDATE support_ai_runs SET unbilled_model_lookup = TRUE WHERE price_id IS NOT NULL
        `),
      ).rejects.toMatchObject({ cause: { code: '23514' } });

      expect((await report()).attemptCosts).toEqual([
        {
          channel: 'OTHER',
          route: 'CONFIGURED',
          recordedCalls: 2,
          pricedCalls: 1,
          unbilledCalls: 1,
          pricedSubsetUsdMicros: '2',
          totalEstimatedUsdMicros: '2',
        },
      ]);
      await recordHistoricalProbe(null, model);
      await recordHistoricalProbe(false, model);
      const usage = await service.usage(tenantA, owner, { breakdown: 'channel' });
      expect(usage.rows).toEqual([
        expect.objectContaining({
          calls: 4,
          failures: 2,
          pricedCalls: 1,
          unbilledCalls: 1,
          estimatedCostMicros: '2',
        }),
      ]);
      expect((await report()).attemptCosts).toEqual([
        expect.objectContaining({
          recordedCalls: 4,
          pricedCalls: 1,
          unbilledCalls: 1,
          pricedSubsetUsdMicros: '2',
          totalEstimatedUsdMicros: null,
        }),
      ]);
    });

    it('reports a metadata-only probe with known zero cost and no priced generation', async () => {
      const fetch = vi.fn(async () => Response.json({ error: {} }, { status: 404 }));
      adapters.set('OPENAI', new OpenAiAdapter({ fetch }));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('credential'),
        apiKey: KEY,
      });

      await service.test(tenantA, owner, 'OPENAI', { model, idempotencyKey: key('probe') });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((await reservations()).rows).toEqual([]);
      const usage = await service.usage(tenantA, owner, { breakdown: 'channel' });
      expect(usage.rows).toEqual([
        expect.objectContaining({
          calls: 1,
          pricedCalls: 0,
          unbilledCalls: 1,
          estimatedCostMicros: '0',
        }),
      ]);
      expect((await report()).attemptCosts).toEqual([
        expect.objectContaining({
          recordedCalls: 1,
          pricedCalls: 0,
          unbilledCalls: 1,
          totalEstimatedUsdMicros: '0',
        }),
      ]);

      await recordHistoricalProbe(null);
      const mixed = await service.usage(tenantA, owner, { breakdown: 'channel' });
      expect(mixed.rows).toEqual([
        expect.objectContaining({
          calls: 2,
          pricedCalls: 0,
          unbilledCalls: 1,
          estimatedCostMicros: null,
        }),
      ]);
      expect((await report()).attemptCosts).toEqual([
        expect.objectContaining({
          recordedCalls: 2,
          pricedCalls: 0,
          unbilledCalls: 1,
          totalEstimatedUsdMicros: null,
        }),
      ]);
    });

    it('rejects a generation probe for the pinned OpenAI mini model without a valid price', async () => {
      const c = ctx.container;
      const effectiveFrom = new Date(c.clock.now().getTime() - 1).toISOString();
      await c.database.db.execute(sql`
        INSERT INTO support_ai_model_prices
          (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
        VALUES (${c.ids.uuid()}, 'OPENAI', ${SUPPORT_AI_STANDARD_OPENAI_MODEL}, ${effectiveFrom}, 0, 0)
      `);
      const fetch = vi.fn(async (_url: string, _request: RequestInit) =>
        Response.json({ id: SUPPORT_AI_STANDARD_OPENAI_MODEL }),
      );
      adapters.set('OPENAI', new OpenAiAdapter({ fetch }));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('credential'),
        apiKey: KEY,
      });

      await expect(
        service.test(tenantA, owner, 'OPENAI', {
          model: SUPPORT_AI_STANDARD_OPENAI_MODEL,
          idempotencyKey: key('probe'),
        }),
      ).rejects.toMatchObject({ code: 'support_ai.test_price_unverified' });
      expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET']);
      expect((await reservations()).rows).toEqual([]);
    });

    it('blocks the generating Z.AI access probe when the price cannot be verified', async () => {
      const fetch = vi.fn(async () => Response.json({}));
      adapters.set('ZAI', new ZaiAdapter({ fetch }));
      await service.setCredential(tenantA, owner, 'ZAI', {
        idempotencyKey: key('credential'),
        apiKey: KEY,
      });

      await expect(
        service.test(tenantA, owner, 'ZAI', { model: 'glm', idempotencyKey: key('probe') }),
      ).rejects.toMatchObject({ code: 'support_ai.test_price_unverified' });
      expect(fetch).not.toHaveBeenCalled();
      expect((await reservations()).rows).toEqual([]);
    });
  });

  it('starts every tenant OFF with no row and no key', async () => {
    const view = await service.view(tenantA, owner);
    // The retired per-epoch limit is still READ for older web bundles (review of PR #241).
    expect(view.config).toEqual({
      ...SUPPORT_AI_DEFAULT_CONFIG,
      maxConsecutiveReplies: SUPPORT_AI_RETIRED_MAX_CONSECUTIVE_REPLIES_DEFAULT,
    });
    expect(view.config.mode).toBe('OFF');
    expect(view.customerImageTransferAvailable).toBe(false);
    expect(view.version).toBe(0);
    expect(view.credentials.every((credential) => !credential.configured)).toBe(true);
    const rows = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM support_ai_configs`,
    );
    expect((rows.rows[0] as { n: number }).n).toBe(0);
  });

  it('saves a configuration under optimistic versioning', async () => {
    const first = await service.update(tenantA, owner, {
      idempotencyKey: key('a'),
      expectedVersion: null,
      config: assist(),
    });
    expect(first.version).toBe(1);
    const second = await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: 1,
      config: assist({ settleDelaySeconds: 10 }),
    });
    expect(second.version).toBe(2);
    // Somebody saved meanwhile: refused, not overwritten.
    await expect(
      service.update(tenantA, owner, {
        idempotencyKey: key('c'),
        expectedVersion: 1,
        config: assist(),
      }),
    ).rejects.toSatisfy(isNexaError);
  });

  it('refuses a settle delay outside 3–30 seconds, at the schema and at the table', async () => {
    await expect(
      service.update(tenantA, owner, {
        idempotencyKey: key('a'),
        expectedVersion: null,
        config: assist({ settleDelaySeconds: 2 }),
      }),
    ).rejects.toThrow();
    await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: null,
      config: assist(),
    });
    await expect(
      ctx.container.database.db.execute(
        sql`UPDATE support_ai_configs SET settle_delay_seconds = 31`,
      ),
    ).rejects.toThrow();
  });

  it('lets entering automatic replies require support_ai.auto_reply, but never leaving them', async () => {
    const admin = await createAdmin(ctx.container, tenantA, {
      username: 'cfg',
      roleKeys: ['owner'],
    });
    await ctx.container.database.db.execute(
      sql`INSERT INTO admin_permission_overrides (tenant_id, admin_id, permission_key, effect, reason, created_by_admin_id)
          VALUES (${SEED_IDS.tenantA}, ${admin.id}, 'support_ai.auto_reply', 'DENY', 'test', ${owner.id})`,
    );
    const configurer = adminActorFor(admin);
    await service.update(tenantA, configurer, {
      idempotencyKey: key('a'),
      expectedVersion: null,
      config: assist(),
    });
    await expect(
      service.update(tenantA, configurer, {
        idempotencyKey: key('b'),
        expectedVersion: 1,
        config: assist({ mode: 'AUTO_REPLY_SAFE', autoTopics: ['APP_SETUP'] }),
      }),
    ).rejects.toSatisfy(isNexaError);
    // The owner may enter it…
    await service.update(tenantA, owner, {
      idempotencyKey: key('c'),
      expectedVersion: 1,
      config: assist({ mode: 'AUTO_REPLY_SAFE', autoTopics: ['APP_SETUP'] }),
    });
    // …and the configurer may leave it.
    const left = await service.update(tenantA, configurer, {
      idempotencyKey: key('d'),
      expectedVersion: 2,
      config: assist(),
    });
    expect(left.config.mode).toBe('ASSIST_ONLY');
  });

  it('Phase 4 PR-1: refuses AUTO_REPLY_SAFE with no topic, and never rewrites a stored one', async () => {
    await service.update(tenantA, owner, {
      idempotencyKey: key('a'),
      expectedVersion: null,
      config: assist(),
    });
    await expect(
      service.update(tenantA, owner, {
        idempotencyKey: key('b'),
        expectedVersion: 1,
        config: assist({ mode: 'AUTO_REPLY_SAFE', autoTopics: [] }),
      }),
    ).rejects.toMatchObject({ code: 'support_ai.auto_topics_required' });
    // Nothing was written: the stored configuration is the one saved before.
    const view = await service.view(tenantA, owner);
    expect(view.version).toBe(1);
    expect(view.config.mode).toBe('ASSIST_ONLY');
    expect(view.config.autoTopics).toEqual([]);
  });

  it('refuses configuration to a role without support_ai.configure', async () => {
    const support = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'sup', roleKeys: ['support'] }),
    );
    await expect(service.view(tenantA, support)).rejects.toSatisfy(isNexaError);
    await expect(
      service.setCredential(tenantA, support, 'OPENAI', { idempotencyKey: key('a'), apiKey: KEY }),
    ).rejects.toSatisfy(isNexaError);
  });

  it('stores a key one way: never in a view, an audit row or a log, and only the adapter sees it', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const view = await service.view(tenantA, owner);
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(view.credentials.find((c) => c.provider === 'OPENAI')?.configured).toBe(true);
    const leaks = await ctx.container.database.db.execute(
      sql`SELECT (SELECT count(*) FROM audit_logs WHERE before::text LIKE ${'%' + KEY + '%'} OR after::text LIKE ${'%' + KEY + '%'})
              + (SELECT count(*) FROM operational_events WHERE context::text LIKE ${'%' + KEY + '%'})
              + (SELECT count(*) FROM support_ai_provider_credentials WHERE api_key_ciphertext LIKE ${'%' + KEY + '%'}) AS n`,
    );
    expect(Number((leaks.rows[0] as { n: number | string }).n)).toBe(0);
    await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    expect(openai.seenKeys).toEqual([KEY]);
  });

  it('refuses a region for a provider that has none', async () => {
    await expect(
      service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('a'),
        apiKey: KEY,
        region: 'CHINA',
      }),
    ).rejects.toSatisfy(isNexaError);
  });

  it('a rejected test opens credential_rejected once; replacing the key closes it', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.next = { outcome: 'AUTH_FAILED', quota: false, code: 'openai.http_401' };
    await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    const open = async () =>
      (
        await ctx.container.database.db.execute(
          sql`SELECT count(*)::int AS n FROM operational_events WHERE code = ${SUPPORT_AI_CREDENTIAL_REJECTED_CODE} AND resolved_at IS NULL`,
        )
      ).rows[0] as { n: number };
    expect((await open()).n).toBe(1);
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('b'),
      apiKey: `${KEY}-new`,
    });
    expect((await open()).n).toBe(0);
    // OPS-05: replacing a key is not the provider accepting one, and the event says which.
    const said = await ctx.container.database.db.execute(sql`
      SELECT code, context ->> 'reason' AS reason FROM operational_events
       WHERE code LIKE 'support.ai_provider.credential_%' ORDER BY first_seen_at, id
    `);
    expect(said.rows).toEqual([
      { code: SUPPORT_AI_CREDENTIAL_REJECTED_CODE, reason: null },
      { code: 'support.ai_provider.credential_changed', reason: 'KEY_REPLACED' },
    ]);
  });

  it('deleting a key deletes the row and its breaker state', async () => {
    await service.setCredential(tenantA, owner, 'ANTHROPIC', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const removed = await service.deleteCredential(tenantA, owner, 'ANTHROPIC', key('b'));
    expect(removed.removed).toBe(true);
    const view = await service.view(tenantA, owner);
    expect(view.credentials.find((c) => c.provider === 'ANTHROPIC')?.configured).toBe(false);
  });

  it('the breaker opens on the third consecutive transient failure and closes on a success', async () => {
    await service.setCredential(tenantA, owner, 'ZAI', { idempotencyKey: key('a'), apiKey: KEY });
    const now = new Date();
    const keySetAt = (await store.read(tenantA, 'ZAI'))!.keySetAt;
    expect(
      (await store.recordResult(tenantA, 'ZAI', keySetAt, 'TRANSIENT_FAILURE', now))?.trippedUntil,
    ).toBeNull();
    expect(
      (await store.recordResult(tenantA, 'ZAI', keySetAt, 'TRANSIENT_FAILURE', now))?.trippedUntil,
    ).toBeNull();
    expect(
      (await store.recordResult(tenantA, 'ZAI', keySetAt, 'TRANSIENT_FAILURE', now))?.trippedUntil,
    ).not.toBeNull();
    expect(await store.recordResult(tenantA, 'ZAI', keySetAt, 'SUCCESS', now)).toEqual({
      trippedUntil: null,
      consecutiveFailures: 0,
    });
  });

  it('releases an unused claim without undoing a provider failure recorded at the same clock instant', async () => {
    await service.setCredential(tenantA, owner, 'ZAI', {
      idempotencyKey: key('probe'),
      apiKey: KEY,
    });
    const now = new Date();
    const keySetAt = (await store.read(tenantA, 'ZAI'))!.keySetAt;
    for (let index = 0; index < 3; index += 1)
      await store.recordResult(tenantA, 'ZAI', keySetAt, 'TRANSIENT_FAILURE', now);
    const initial = (await store.states(tenantA)).find((row) => row.provider === 'ZAI')!;
    const previous = { trip: initial.trippedUntil!, failures: initial.consecutiveFailures };
    const claimedAt = new Date(previous.trip.getTime() + 1);
    expect(await store.claimProbe(tenantA, 'ZAI', keySetAt, claimedAt, previous)).toBe(true);
    await store.releaseUnusedProbe(tenantA, 'ZAI', keySetAt, claimedAt, previous);
    expect(
      (await store.states(tenantA)).find((row) => row.provider === 'ZAI')?.trippedUntil,
    ).toEqual(previous.trip);
    expect(await store.claimProbe(tenantA, 'ZAI', keySetAt, claimedAt, previous)).toBe(true);
    const failure = await store.recordResult(
      tenantA,
      'ZAI',
      keySetAt,
      'TRANSIENT_FAILURE',
      claimedAt,
    );
    await store.releaseUnusedProbe(tenantA, 'ZAI', keySetAt, claimedAt, previous);
    expect((await store.states(tenantA)).find((row) => row.provider === 'ZAI')).toMatchObject(
      failure!,
    );
    expect(failure?.consecutiveFailures).toBe(previous.failures + 1);
  });

  it('appends a price version only through the audited installation owner path', async () => {
    const c = ctx.container;
    c.setInstallationTenant(tenantA.tenantId);
    const foreign = adminActorFor(
      await createAdmin(c, tenantB, {
        username: 'unrelated-owner',
        roleKeys: ['owner'],
      }),
    );
    const support = adminActorFor(
      await createAdmin(c, tenantA, {
        username: 'support-operator',
        roleKeys: ['support'],
      }),
    );
    const rates = {
      inputMicrosPerMillion: '1000000',
      outputMicrosPerMillion: '5000000',
      cachedInputMicrosPerMillion: '500000',
      cacheWriteMicrosPerMillion: null,
      cacheWriteFiveMinuteMicrosPerMillion: '1200000',
      cacheWriteOneHourMicrosPerMillion: '2000000',
    };
    const command = {
      idempotencyKey: key('price'),
      provider: 'ANTHROPIC',
      model: 'claude-fixture',
      rates,
      imageInputTokens: 2000,
      audioMicrosPerMinute: null,
      longPrompt: {
        thresholdTokens: 100_000,
        rates: {
          ...rates,
          inputMicrosPerMillion: '2000000',
        },
      },
    };
    await expect(c.supportAiPricing.put(tenantB, foreign, command)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(c.supportAiPricing.list(tenantA, support)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(
      c.supportAiPricing.put(tenantA, owner, {
        ...command,
        rates: { ...rates, inputMicrosPerMillion: '9223372036854775808' },
      }),
    ).rejects.toThrow();
    await expect(
      c.supportAiPricing.put(tenantA, owner, {
        ...command,
        effectiveFrom: '2001-01-01T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    await c.supportAiConfig.setCredential(tenantA, owner, 'ZAI', {
      idempotencyKey: key('price-privacy'),
      apiKey: KEY,
    });
    await expect(
      c.supportAiPricing.put(tenantA, owner, { ...command, model: KEY }),
    ).rejects.toMatchObject({
      kind: 'VALIDATION',
    });
    const previousPrices = (await c.supportAiPricing.list(tenantA, owner)).rows;
    const requestedNow = c.clock.now();
    await expect(
      c.supportAiPricing.put(tenantA, owner, {
        ...command,
        effectiveFrom: new Date(requestedNow.getTime() + 10_000).toISOString(),
      }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    const first = await c.supportAiPricing.put(tenantA, owner, command);
    expect(Date.parse(first.effectiveFrom)).toBeGreaterThanOrEqual(requestedNow.getTime() + 30_000);
    expect(first).toMatchObject({ provider: 'ANTHROPIC', model: 'claude-fixture', rates });
    await expect(c.supportAiPricing.put(tenantA, owner, command)).resolves.toEqual(first);
    const future = new Date(c.clock.now().getTime() + 86_400_000).toISOString();
    const next = await c.supportAiPricing.put(tenantA, owner, {
      ...command,
      effectiveFrom: future,
      idempotencyKey: key('next-price'),
      rates: { ...rates, inputMicrosPerMillion: '3000000' },
    });
    expect(next.id).not.toBe(first.id);
    const published = (await c.supportAiPricing.list(tenantA, owner)).rows;
    const appendedIds = new Set([next.id, first.id]);
    expect(published.filter(({ id }) => appendedIds.has(id))).toEqual([next, first]);
    expect(published.filter(({ id }) => !appendedIds.has(id))).toEqual(previousPrices);
    const audit = await c.database.db.execute(sql`
      SELECT count(*)::int AS n FROM audit_logs
      WHERE action = 'support_ai.price.append' AND result = 'SUCCESS'
    `);
    expect(audit.rows).toEqual([{ n: 2 }]);
    const leaked = await c.database.db.execute(sql`
      SELECT (SELECT count(*) FROM support_ai_model_prices WHERE model = ${KEY})::int AS rates,
        (SELECT count(*) FROM audit_logs WHERE after::text LIKE ${'%' + KEY + '%'})::int AS audit
    `);
    expect(leaked.rows).toEqual([{ rates: 0, audit: 0 }]);
  });

  it('rejects a reviewed rate that lost its activation window before commit', async () => {
    const c = ctx.container;
    const rates = new DrizzleSupportAiPriceRepository(c.database.db);
    const model = 'fixture-commit-delay';
    const id = c.ids.uuid();
    const command = {
      provider: 'OPENAI' as const,
      idempotencyKey: key('price'),
      model,
      imageInputTokens: null,
      audioMicrosPerMinute: null,
      longPrompt: null,
      rates: {
        inputMicrosPerMillion: '1000',
        outputMicrosPerMillion: '5000',
        cachedInputMicrosPerMillion: null,
        cacheWriteMicrosPerMillion: null,
        cacheWriteFiveMinuteMicrosPerMillion: null,
        cacheWriteOneHourMicrosPerMillion: null,
      },
    };
    // Start just beyond the commit floor and hold the transaction open after the INSERT.
    const effectiveFrom = new Date(Date.now() + 16_000);
    let inserted = false;
    await expect(
      c.uow.run(tenantA, async (tx) => {
        expect(await rates.append(tx, id, effectiveFrom, command)).toMatchObject({ id });
        inserted = true;
        await tx.tx.execute(
          sql`SELECT pg_sleep(greatest(0, extract(epoch FROM (${effectiveFrom.toISOString()}::timestamptz - clock_timestamp())) - 14))`,
        );
      }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'support_ai_price_activation_window' },
    });
    expect(inserted).toBe(true);
    const after = await c.database.db.execute(
      sql`SELECT id FROM support_ai_model_prices WHERE id = ${id}`,
    );
    expect(after.rows).toEqual([]);
  });

  it('records a telemetry row for a connection test, with no prompt and no key', async () => {
    const model = 'gpt-telemetry-fixture';
    const grants = await ctx.container.database.db.execute(sql`
      SELECT role,
             has_table_privilege(role, 'support_ai_model_prices', 'SELECT') AS read,
             has_table_privilege(role, 'support_ai_model_prices', 'INSERT') AS append,
             has_table_privilege(role, 'support_ai_model_prices', 'UPDATE,DELETE') AS rewrite
      FROM (VALUES ('nexa_app'), ('nexa_system')) AS roles(role) ORDER BY role
    `);
    expect(grants.rows).toEqual([
      { role: 'nexa_app', read: true, append: false, rewrite: false },
      { role: 'nexa_system', read: true, append: true, rewrite: false },
    ]);
    const currentPrice = '37ab1ee2-b61b-4ce7-b3bf-ddd24732f5ee';
    await ctx.container.database.db.execute(sql`
      INSERT INTO support_ai_model_prices (
        id, provider, model, effective_from, input_micros_per_million,
        output_micros_per_million, cached_input_micros_per_million
      ) VALUES
        (gen_random_uuid(), 'OPENAI', ${model}, '2000-01-01', 9000000, 9000000, 9000000),
        (${currentPrice}, 'OPENAI', ${model}, '2001-01-01', 1000000, 4000000, 500000),
        (gen_random_uuid(), 'OPENAI', ${model}, '2100-01-01', 2000000, 5000000, 9000000),
        (gen_random_uuid(), 'ANTHROPIC', ${model}, '2002-01-01', 3000000, 6000000, 9000000)
    `);
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.next = {
      outcome: 'OK',
      output: {},
      usage: { inputTokens: null, outputTokens: null },
      model,
    };
    const output = decided();
    openai.generated = [
      {
        ...output,
        model,
        usage: {
          inputTokens: 12,
          outputTokens: 8,
          cachedInputTokens: 4,
          reasoningOutputTokens: 3,
          cacheAccounting: 'INPUT_SUBSET',
        },
      },
    ];
    await service.test(tenantA, owner, 'OPENAI', { model, idempotencyKey: key('t') });
    const usage = await service.usage(tenantA, owner, { breakdown: 'channel' });
    // The model lookup and the structured generation: two calls, both answered.
    expect(usage.rows).toEqual([
      expect.objectContaining({
        provider: 'OPENAI',
        operation: 'CONNECTION_TEST',
        channel: 'PROBE',
        calls: 2,
        failures: 0,
        estimatedCostMicros: '42',
        pricedCalls: 1,
      }),
    ]);
    const breakdown = await ctx.container.database.db.execute(sql`
      SELECT cached_input_tokens, reasoning_output_tokens, cache_accounting, image_count,
             usage_source, channel, route, price_id, est_cost_micros::text AS estimate
      FROM support_ai_runs ORDER BY created_at, id
    `);
    expect(breakdown.rows).toEqual([
      {
        cached_input_tokens: null,
        reasoning_output_tokens: null,
        cache_accounting: null,
        image_count: 0,
        usage_source: 'UNKNOWN',
        channel: 'PROBE',
        route: 'PROBE',
        price_id: currentPrice,
        estimate: null,
      },
      {
        cached_input_tokens: 4,
        reasoning_output_tokens: 3,
        cache_accounting: 'INPUT_SUBSET',
        image_count: 0,
        usage_source: 'REPORTED',
        channel: 'PROBE',
        route: 'PROBE',
        price_id: currentPrice,
        estimate: '42',
      },
    ]);
    const leaks = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM support_ai_runs
           WHERE row_to_json(support_ai_runs)::text LIKE ${'%' + KEY + '%'}
              OR row_to_json(support_ai_runs)::text LIKE ${'%وصل%'}`,
    );
    expect((leaks.rows[0] as { n: number }).n).toBe(0);
  });

  it('groups the same operation separately by channel and preserves legacy telemetry', async () => {
    await ctx.container.database.db.execute(sql`
      INSERT INTO support_ai_runs (
        id, tenant_id, provider, model, operation, outcome, attempt_index, latency_ms, channel, created_at
      ) VALUES
        (gen_random_uuid(), ${tenantA.tenantId}, 'OPENAI', 'fixture-model', 'AUTO_DECISION', 'OK', 0, 40, 'CHAT', now()),
        (gen_random_uuid(), ${tenantA.tenantId}, 'OPENAI', 'fixture-model', 'AUTO_DECISION', 'OK', 0, 20, 'TICKET', now()),
        (gen_random_uuid(), ${tenantA.tenantId}, 'OPENAI', 'fixture-model', 'AUTO_DECISION', 'OK', 0, 30, null, now())
    `);
    const usage = await service.usage(tenantA, owner, { breakdown: 'channel' });
    const legacy = await service.usage(tenantA, owner);
    expect(legacy.rows).toEqual([
      expect.objectContaining({
        provider: 'OPENAI',
        operation: 'AUTO_DECISION',
        calls: 3,
        avgLatencyMs: 30,
      }),
    ]);
    expect(legacy.rows[0]).not.toHaveProperty('channel');
    expect(usage.rows).toHaveLength(3);
    expect(usage.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'CHAT', calls: 1, avgLatencyMs: 40 }),
        expect.objectContaining({ channel: 'TICKET', calls: 1, avgLatencyMs: 20 }),
        expect.objectContaining({ channel: null, calls: 1, avgLatencyMs: 30 }),
      ]),
    );
  });

  // ---------------------------------------------------------------------------------------
  // Program §11 — the capability test runs the runtime request, and says which check failed.
  // ---------------------------------------------------------------------------------------

  const runRows = async () =>
    (
      await ctx.container.database.db.execute(
        sql`SELECT outcome, failure_class, http_status, provider_error_type, provider_error_param,
                   schema_issue_path, schema_issue_code, job_id
              FROM support_ai_runs ORDER BY created_at, id`,
      )
    ).rows as Record<string, unknown>[];

  it('keeps credential echoes out of probe and runtime diagnostics', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const config = assist();
    await service.update(tenantA, owner, {
      idempotencyKey: key('c'),
      expectedVersion: null,
      config,
    });
    const code = `adapter.${KEY}`;
    openai.next = {
      outcome: 'AUTH_FAILED',
      quota: false,
      code,
      detail: {
        failureClass: 'auth',
        httpStatus: 401,
        providerErrorCode: KEY,
        providerErrorType: code,
        providerErrorParam: KEY,
      },
    };
    const probe = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(probe).toMatchObject({ outcome: 'AUTH_FAILED', code: 'support_ai.provider_error' });
    expect(JSON.stringify(probe)).not.toContain(KEY);

    openai.generated = [{ outcome: 'TEMPORARY', code }];
    const generated = await generate();
    expect(generated.outcome).toMatchObject({
      outcome: 'TEMPORARY',
      code: 'support_ai.provider_error',
    });
    const stored = await ctx.container.database.db.execute(sql`
      SELECT failure_code, provider_error_code, provider_error_type, provider_error_param
      FROM support_ai_runs
    `);
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows).toEqual(
      Array.from({ length: 2 }, () => ({
        failure_code: 'support_ai.provider_error',
        provider_error_code: null,
        provider_error_type: null,
        provider_error_param: null,
      })),
    );
    const operations = await ctx.container.database.db.execute(sql`
      SELECT context FROM operational_events WHERE code = ${SUPPORT_AI_CREDENTIAL_REJECTED_CODE}
    `);
    expect(operations.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(operations.rows)).not.toContain(KEY);
  });

  // The field failure: «Test Connection: OK», yet every draft failed. A model that can be
  // LISTED but rejects strict structured output must never read as OK again.
  it('a listed model that rejects strict structured output is not OK, and says why', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await service.update(tenantA, owner, {
      idempotencyKey: key('c'),
      expectedVersion: null,
      config: assist(),
    });
    openai.generated = [
      {
        outcome: 'INVALID_OUTPUT',
        code: 'openai.http_400',
        detail: {
          failureClass: 'unsupported_capability',
          httpStatus: 400,
          providerErrorCode: null,
          providerErrorType: 'invalid_request_error',
          providerErrorParam: 'response_format',
        },
      },
    ];
    const answer = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(answer).toMatchObject({
      outcome: 'INVALID_OUTPUT',
      code: 'openai.http_400',
      failureClass: 'unsupported_capability',
    });
    expect(answer.checks.map((check) => [check.check, check.result])).toEqual([
      ['MODEL_ACCESS', 'PASS'],
      ['STRUCTURED_GENERATION', 'FAIL'],
      ['DECISION_SCHEMA', 'NOT_TESTED'],
      ['VISION', 'NOT_TESTED'],
    ]);
    expect(answer.checks[1]).toMatchObject({
      httpStatus: 400,
      providerErrorType: 'invalid_request_error',
      providerErrorParam: 'response_format',
    });
    // The SAME request the runtime sends: the decision schema, its name, its token budget.
    const sent = openai.requests[0]!;
    const config = assist();
    const original = capabilityTestRequest(config, 'gpt-5.5', false);
    expect(sent).toEqual({ ...original, ...minimiseProviderText(original, [KEY]) });
    expect(sent.jsonSchema).toBe(SUPPORT_AI_DECISION_JSON_SCHEMA);
    // Stored coherently: the last test is not OK, and why.
    const view = await service.view(tenantA, owner);
    expect(view.credentials.find((c) => c.provider === 'OPENAI')).toMatchObject({
      lastTestOutcome: 'INVALID_OUTPUT',
      lastTestFailureClass: 'unsupported_capability',
    });
    expect(await runRows()).toEqual([
      expect.objectContaining({ outcome: 'OK', failure_class: null }),
      expect.objectContaining({
        outcome: 'INVALID_OUTPUT',
        failure_class: 'unsupported_capability',
        http_status: 400,
        provider_error_type: 'invalid_request_error',
        provider_error_param: 'response_format',
        job_id: null,
      }),
    ]);
  });

  it('an answer that is not NEXA’s decision fails the schema check, with the field', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.generated = [decided({ ...DECISION, topic: 'SOMETHING_ELSE' })];
    const answer = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(answer).toMatchObject({ outcome: 'INVALID_OUTPUT', failureClass: 'schema_invalid' });
    expect(answer.checks.find((check) => check.check === 'STRUCTURED_GENERATION')?.result).toBe(
      'PASS',
    );
    expect(answer.checks.find((check) => check.check === 'DECISION_SCHEMA')).toMatchObject({
      result: 'FAIL',
      issuePath: 'topic',
    });
    expect(JSON.stringify(answer)).not.toContain('SOMETHING_ELSE');
    expect((await runRows())[1]).toMatchObject({
      outcome: 'INVALID_OUTPUT',
      failure_class: 'schema_invalid',
      schema_issue_path: 'topic',
    });
  });

  // Review N5: the readiness signal is the STRICT parse an automatic reply uses — an answer
  // an Assist draft would tolerate (an over-long operator note) is not «OK» here.
  it('the schema check is strict: an over-long intent fails it, naming the field', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.generated = [decided({ ...DECISION, intent: 'ا'.repeat(121) })];
    const answer = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(answer).toMatchObject({ outcome: 'INVALID_OUTPUT', failureClass: 'schema_invalid' });
    expect(answer.checks.find((check) => check.check === 'DECISION_SCHEMA')).toMatchObject({
      result: 'FAIL',
      issuePath: 'intent',
      issueCode: 'too_big',
    });
  });

  it('is OK only when every check passed; vision is tested only when on, and only if declared', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const fallbackKey = 'nexa-other-provider-fixture';
    await service.setCredential(tenantA, owner, 'ANTHROPIC', {
      idempotencyKey: key('a'),
      apiKey: fallbackKey,
    });
    openai.generated = [decided()];
    const plain = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(plain.outcome).toBe('OK');
    expect(plain.failureClass).toBeNull();
    expect(plain.checks.map((check) => check.result)).toEqual([
      'PASS',
      'PASS',
      'PASS',
      'NOT_TESTED',
    ]);
    expect(openai.generateCalls).toBe(1);

    await service.update(tenantA, owner, {
      idempotencyKey: key('c'),
      expectedVersion: null,
      config: assist({
        visionEnabled: true,
        fallbacks: [{ provider: 'ANTHROPIC', model: 'claude-haiku-4-5' }],
        toneInstructions: `Never echo ${KEY}, ${fallbackKey} or probe@example.test`,
      }),
    });
    // This scripted adapter declares no vision: the image is never sent.
    openai.generated = [decided()];
    const blind = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(blind.outcome).toBe('OK');
    expect(blind.checks[3]).toMatchObject({ check: 'VISION', result: 'UNSUPPORTED' });
    expect(openai.generateCalls).toBe(2);

    Object.assign(openai.capabilities, {
      vision: true,
      imageMediaTypes: ['image/png'],
      maxImageBytes: 1024,
    });
    openai.generated = [decided(), { outcome: 'TIMEOUT' }];
    const seeing = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(openai.requests.at(-1)?.messages[0]?.images?.length).toBe(1);
    expect(JSON.stringify(openai.requests)).not.toContain(KEY);
    expect(JSON.stringify(openai.requests)).not.toContain('probe@example.test');
    expect(JSON.stringify(openai.requests)).not.toContain(fallbackKey);
    expect(seeing).toMatchObject({ outcome: 'TIMEOUT', failureClass: 'timeout' });
    expect(seeing.checks[3]).toMatchObject({ check: 'VISION', result: 'FAIL' });
  });

  it('a replayed test key answers the first result and calls nothing', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.generated = [decided()];
    const testKey = key('t');
    const first = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: testKey,
    });
    const calls = openai.generateCalls + openai.seenKeys.length;
    const again = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: testKey,
    });
    expect(again).toEqual(first);
    expect(openai.generateCalls + openai.seenKeys.length).toBe(calls);
    // The same key for another model is another question, refused.
    await expect(
      service.test(tenantA, owner, 'OPENAI', { model: 'other-model', idempotencyKey: testKey }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH });
  });

  // Review N5: the test makes paid calls; a second press within 30 s calls nothing.
  it('refuses a second test of one key within the cooldown, before any call', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.generated = [decided()];
    await testNow(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    const calls = openai.generateCalls + openai.seenKeys.length;
    await expect(
      testNow(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') }),
    ).rejects.toMatchObject({ code: 'support_ai.test_too_soon' });
    expect(openai.generateCalls + openai.seenKeys.length).toBe(calls);
    // Another provider's key has its own cooldown.
    await service.setCredential(tenantA, owner, 'ANTHROPIC', {
      idempotencyKey: key('b'),
      apiKey: KEY,
    });
    await expect(
      testNow(tenantA, owner, 'ANTHROPIC', { model: 'claude-x', idempotencyKey: key('t') }),
    ).resolves.toBeTruthy();
  });

  // Review N4: a new key is a new question; and a passed test carries no failure class.
  it('replacing a key clears the last test and its failure class; OK never has a class', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.next = { outcome: 'AUTH_FAILED', quota: true, code: 'openai.quota' };
    await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    const before = (await service.view(tenantA, owner)).credentials.find(
      (c) => c.provider === 'OPENAI',
    );
    expect(before).toMatchObject({ lastTestOutcome: 'AUTH_FAILED', lastTestFailureClass: 'quota' });
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('b'),
      apiKey: `${KEY}-new`,
    });
    const after = (await service.view(tenantA, owner)).credentials.find(
      (c) => c.provider === 'OPENAI',
    );
    expect(after).toMatchObject({
      lastTestOutcome: null,
      lastTestFailureClass: null,
      lastTestedAt: null,
    });
    await expect(
      ctx.container.database.db.execute(
        sql`UPDATE support_ai_provider_credentials
               SET last_test_outcome = 'OK', last_test_failure_class = 'timeout'`,
      ),
    ).rejects.toMatchObject({
      cause: { constraint: 'support_ai_provider_credentials_test_failure_shape_check' },
    });
  });

  it('a model lookup that fails stops the test before anything is generated', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.next = { outcome: 'AUTH_FAILED', quota: true, code: 'openai.quota' };
    const answer = await service.test(tenantA, owner, 'OPENAI', {
      model: 'gpt-5.5',
      idempotencyKey: key('t'),
    });
    expect(answer).toMatchObject({ outcome: 'AUTH_FAILED', failureClass: 'quota' });
    expect(answer.checks.map((check) => check.result)).toEqual([
      'FAIL',
      'NOT_TESTED',
      'NOT_TESTED',
      'NOT_TESTED',
    ]);
    expect(openai.generateCalls).toBe(0);
  });

  // --- Substitute review of PR #199 ----------------------------------------------------------

  const openRejections = async () =>
    (
      (
        await ctx.container.database.db.execute(
          sql`SELECT count(*)::int AS n FROM operational_events WHERE code = ${SUPPORT_AI_CREDENTIAL_REJECTED_CODE} AND resolved_at IS NULL`,
        )
      ).rows[0] as { n: number }
    ).n;
  const credentialRow = async (provider: SupportAiProvider) =>
    (
      await ctx.container.database.db.execute(
        sql`SELECT rejected_at, consecutive_failures, tripped_until FROM support_ai_provider_credentials WHERE provider = ${provider}`,
      )
    ).rows[0] as {
      rejected_at: unknown;
      consecutive_failures: number;
      tripped_until: unknown;
    };
  const generate = (instance = chain()) =>
    instance.generate(tenantA, {
      operation: 'ASSIST_DRAFT',
      conversationId: null,
      request: {
        system: 's',
        messages: [],
        jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
        schemaName: 'support_decision',
        maxOutputTokens: 50,
      },
    });

  // Finding 1: the CRITICAL permission's refusal leaves its own trail.
  it('a refused entry into automatic replies leaves one DENIED audit row and one denial event naming auto_reply', async () => {
    const admin = await createAdmin(ctx.container, tenantA, {
      username: 'cfg',
      roleKeys: ['owner'],
    });
    await ctx.container.database.db.execute(
      sql`INSERT INTO admin_permission_overrides (tenant_id, admin_id, permission_key, effect, reason, created_by_admin_id)
          VALUES (${SEED_IDS.tenantA}, ${admin.id}, 'support_ai.auto_reply', 'DENY', 'test', ${owner.id})`,
    );
    const configurer = adminActorFor(admin);
    await service.update(tenantA, configurer, {
      idempotencyKey: key('a'),
      expectedVersion: null,
      config: assist(),
    });
    await expect(
      service.update(tenantA, configurer, {
        idempotencyKey: key('b'),
        expectedVersion: 1,
        config: assist({ mode: 'AUTO_REPLY_SAFE', autoTopics: ['APP_SETUP'] }),
      }),
    ).rejects.toSatisfy(isNexaError);
    const trail = (
      await ctx.container.database.db.execute(
        sql`SELECT
              (SELECT count(*)::int FROM audit_logs WHERE result = 'DENIED'
                 AND after->>'deniedPermission' = 'support_ai.auto_reply') AS audit,
              (SELECT count(*)::int FROM operational_events WHERE code = 'access.permission_denied'
                 AND context->>'permission' = 'support_ai.auto_reply') AS events`,
      )
    ).rows[0] as { audit: number; events: number };
    expect(trail).toEqual({ audit: 1, events: 1 });
  });

  // Finding 6: every write refuses a stopped scope inside its transaction.
  it('refuses a configuration save, a key set and a key delete once the tenant is stopped', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await ctx.container.database.db.execute(
      sql`UPDATE tenants SET status = 'DISABLED' WHERE id = ${SEED_IDS.tenantA}`,
    );
    const refusal = (error: unknown) =>
      isNexaError(error) && error.code === PLATFORM_ERROR_CODES.TENANT_NOT_FOUND;
    await expect(
      service.update(tenantA, owner, {
        idempotencyKey: key('b'),
        expectedVersion: null,
        config: assist(),
      }),
    ).rejects.toSatisfy(refusal);
    await expect(
      service.setCredential(tenantA, owner, 'ANTHROPIC', {
        idempotencyKey: key('c'),
        apiKey: KEY,
      }),
    ).rejects.toSatisfy(refusal);
    await expect(service.deleteCredential(tenantA, owner, 'OPENAI', key('d'))).rejects.toSatisfy(
      refusal,
    );
  });

  it('deleting a rejected key closes its alert', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    openai.next = { outcome: 'AUTH_FAILED', quota: false, code: 'openai.http_401' };
    await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
    expect(await openRejections()).toBe(1);
    await service.deleteCredential(tenantA, owner, 'OPENAI', key('b'));
    expect(await openRejections()).toBe(0);
  });

  it('marks a key rejected only on the transition: a second mark answers false', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const read = await store.read(tenantA, 'OPENAI');
    const now = new Date();
    expect(await store.markRejected(tenantA, 'OPENAI', read!.keySetAt, now)).toBe(true);
    expect(await store.markRejected(tenantA, 'OPENAI', read!.keySetAt, now)).toBe(false);
  });

  // Finding 2: a slow call holding the OLD key changes nothing about the new one.
  it('a 401 from a call made with a since-replaced key neither rejects the new key nor opens an alert', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: null,
      config: assist(),
    });
    openai.during = async () => {
      openai.during = null;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('c'),
        apiKey: `${KEY}-new`,
      });
    };
    openai.next = { outcome: 'AUTH_FAILED', quota: false, code: 'openai.http_401' };
    await generate();
    expect((await credentialRow('OPENAI')).rejected_at).toBeNull();
    expect(await openRejections()).toBe(0);
  });

  it('a transient failure from a call made with a since-replaced key does not count toward the new key’s breaker', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: null,
      config: assist(),
    });
    openai.during = async () => {
      openai.during = null;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('c'),
        apiKey: `${KEY}-new`,
      });
    };
    openai.next = { outcome: 'TIMEOUT' };
    await generate();
    expect((await credentialRow('OPENAI')).consecutive_failures).toBe(0);
  });

  it('an answer from a call made with a since-replaced key never clears the new key’s rejection', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: null,
      config: assist(),
    });
    const answer = openai.next;
    openai.during = async () => {
      openai.during = null;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.setCredential(tenantA, owner, 'OPENAI', {
        idempotencyKey: key('c'),
        apiKey: `${KEY}-new`,
      });
      // The NEW key is refused meanwhile…
      openai.next = { outcome: 'AUTH_FAILED', quota: false, code: 'openai.http_401' };
      await service.test(tenantA, owner, 'OPENAI', { model: 'gpt-5.5', idempotencyKey: key('t') });
      // …and the slow call made with the OLD key then answers.
      openai.next = answer;
    };
    await generate();
    expect((await credentialRow('OPENAI')).rejected_at).not.toBeNull();
    expect(await openRejections()).toBe(1);
  });

  // Finding 3: the half-open probe is ONE call, decided by a conditional write.
  it('claims the half-open probe once: a second claim in the same instant is refused', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    const read = await store.read(tenantA, 'OPENAI');
    const now = new Date();
    const previous = { trip: new Date(now.getTime() - 1_000), failures: 3 };
    await ctx.container.database.db.execute(
      sql`UPDATE support_ai_provider_credentials SET consecutive_failures = ${previous.failures}, tripped_until = ${previous.trip.toISOString()}::timestamptz`,
    );
    expect(await store.claimProbe(tenantA, 'OPENAI', read!.keySetAt, now, previous)).toBe(true);
    expect(await store.claimProbe(tenantA, 'OPENAI', read!.keySetAt, now, previous)).toBe(false);
  });

  it('sends two concurrent calls after the window to the provider once', async () => {
    await service.setCredential(tenantA, owner, 'OPENAI', {
      idempotencyKey: key('a'),
      apiKey: KEY,
    });
    await service.update(tenantA, owner, {
      idempotencyKey: key('b'),
      expectedVersion: null,
      config: assist(),
    });
    const now = new Date();
    await ctx.container.database.db.execute(
      sql`UPDATE support_ai_provider_credentials SET consecutive_failures = 3, tripped_until = ${new Date(now.getTime() - 1_000).toISOString()}::timestamptz`,
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    openai.during = () => gate;
    const fixed = chain({ now: () => now });
    const both = Promise.all([generate(fixed), generate(fixed)]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await both;
    expect(openai.generateCalls).toBe(1);
    expect((await credentialRow('OPENAI')).tripped_until).toBeNull();
  });

  // Nit: the request hash must not be a digest of the key.
  it('keeps the plaintext key out of the idempotency request hash', async () => {
    const idempotencyKey = key('a');
    await service.setCredential(tenantA, owner, 'OPENAI', { idempotencyKey, apiKey: KEY });
    const [row] = (
      await ctx.container.database.db.execute(
        sql`SELECT request_hash FROM request_idempotency WHERE key = ${idempotencyKey}`,
      )
    ).rows as { request_hash: string }[];
    expect(row).toBeDefined();
    const withKey = createHash('sha256')
      .update(
        `{"apiKey":${JSON.stringify(KEY)},"command":"support_ai.credential.set","provider":"OPENAI","region":null}`,
      )
      .digest('hex');
    expect(row!.request_hash).not.toBe(withKey);
    expect(row!.request_hash).not.toContain(createHash('sha256').update(KEY).digest('hex'));
  });
});
