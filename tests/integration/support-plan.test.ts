import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../apps/api/src/infrastructure/persistence/schema';
import type { Database } from '../../apps/api/src/infrastructure/persistence/database';
import { DrizzleBusinessConversationRepository } from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository';
import { DrizzleSupportAnalyticsReader } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-analytics.reader';
import { SEED_IDS, createTestContext, tenantA, tenantB, type TestContext } from './harness';

/**
 * TB10 (program §47) — the support inbox and the support analytics, asked of the PLANNER.
 *
 * A behavioural test cannot tell an index scan from a sequential scan: both return the same
 * rows. So the statements the REAL repositories send are captured on their way out — the
 * inbox through a drizzle logger, the analytics through a recording `execute` — and
 * EXPLAINed against two tenants of a year's history each.
 *
 * What each must show: the tenant-leading index named in the plan, the window (or the
 * keyset) inside its Index Cond, and no sequential scan of the table. With migration 0210's
 * three indexes dropped, five of the six plan cases here fail: the inbox becomes a Seq Scan
 * and a Sort of the tenant's conversations for every page, and the escalation and job
 * counts become sequential scans (`support_ai_runs` keeps its TB4 index).
 */
const ROWS = 20_000;

describe('the support query plans', () => {
  let ctx: TestContext;
  const dialect = new PgDialect();
  let captured: { sql: string; params: unknown[] }[] = [];
  let inbox: DrizzleBusinessConversationRepository;
  let analytics: DrizzleSupportAnalyticsReader;
  const scope = { ...tenantA, botInstanceId: SEED_IDS.botA1 } as never;
  const window = {
    start: new Date(Date.now() - 30 * 86_400_000),
    end: new Date(),
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    await ctx.reset();
    const logged = drizzle(ctx.container.database.pool, {
      schema,
      logger: {
        logQuery: (query: string, params: unknown[]) => {
          captured.push({ sql: query, params: [...params] });
        },
      },
    }) as unknown as Database;
    inbox = new DrizzleBusinessConversationRepository(logged);
    const real = ctx.container.database.db;
    // The reader's own snapshot transaction, each statement captured on its way through it.
    analytics = new DrizzleSupportAnalyticsReader({
      transaction: (fn: (tx: unknown) => Promise<unknown>, config: unknown) =>
        real.transaction(
          (tx) =>
            fn({
              execute: (query: SQL) => {
                const compiled = dialect.sqlToQuery(query);
                captured.push({ sql: compiled.sql, params: [...compiled.params] });
                return tx.execute(query);
              },
            }),
          config as never,
        ),
    } as unknown as Database);

    await ctx.container.database.withClient(async (client) => {
      // A fixture, not an application statement: see `services-plan.test.ts`.
      await client.query('SET statement_timeout = 0');
      try {
        for (const [tenant, bot] of [
          [tenantA.tenantId, SEED_IDS.botA1],
          [tenantB.tenantId, SEED_IDS.botB1],
        ] as const) {
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO telegram_business_connections
               (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id,
                owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
             VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'plan-' || $1::text, '5000001',
                     '5000001', true, ARRAY['can_reply'], now(), now())
             RETURNING id`,
            [tenant, bot],
          );
          // A year of conversations; one in fifty waits for a person.
          await client.query(
            `INSERT INTO business_conversations
               (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id,
                connection_row_id, peer_telegram_user_id, state, control_epoch, handoff_reason,
                last_message_at, last_inbound_at, created_at)
             SELECT gen_random_uuid(), $1::uuid, $2::uuid, '5000001', (7000000 + g)::text,
                    $3::uuid, (7000000 + g)::text,
                    CASE WHEN g % 50 = 0 THEN 'HANDOFF_REQUIRED' WHEN g % 3 = 0 THEN 'HUMAN_ACTIVE'
                         ELSE 'AI_ACTIVE' END,
                    1, CASE WHEN g % 50 = 0 THEN 'HANDOFF_TOPIC' END, t, t, t
               FROM generate_series(1, $4::int) AS g
               CROSS JOIN LATERAL (SELECT now() - (g * interval '1 day' * 365 / $4::int) AS t) s`,
            [tenant, bot, rows[0]!.id, ROWS],
          );
          /*
           * One handoff and one job per conversation, at its own time — and written in
           * time order, newest first, as `business_conversations` itself was generated
           * above (the application appends oldest first, which clusters a window just the
           * same). Each statement below says so with its own ORDER BY. Without it the heap order is whatever plan
           * the SELECT got: pg_statistic survives the reset's TRUNCATE, so an earlier file
           * that left `business_conversations` analysed with one row (tenant_id
           * n_distinct = -1) makes `tenant_id = $1` estimate ONE row here, and the scan is
           * `business_conversations_tenant_id_key` — (tenant_id, id), random-UUID order.
           * The month's 1 643 rows then land on every one of the tenant's ~300 heap pages
           * and the window bound below fails on a correct plan (PR #208, shard 1).
           */
          await client.query(
            `INSERT INTO business_conversation_escalations
               (id, tenant_id, conversation_id, control_epoch, reason, ticket_outcome, created_at)
             SELECT gen_random_uuid(), tenant_id, id, 1, 'LOW_CONFIDENCE', 'NO_CUSTOMER', created_at
               FROM business_conversations WHERE tenant_id = $1::uuid
              ORDER BY created_at DESC, id`,
            [tenant],
          );
          await client.query(
            `INSERT INTO support_ai_jobs
               (id, tenant_id, kind, conversation_id, idempotency_key, state, created_at)
             SELECT gen_random_uuid(), tenant_id, 'ASSIST_DRAFT', id, 'plan-' || id::text,
                    'FAILED', created_at
               FROM business_conversations WHERE tenant_id = $1::uuid
              ORDER BY created_at DESC, id`,
            [tenant],
          );
          await client.query(
            `INSERT INTO support_ai_runs
               (id, tenant_id, operation, provider, model, attempt_index, latency_ms,
                input_tokens, output_tokens, outcome, created_at)
             SELECT gen_random_uuid(), tenant_id, 'ASSIST_DRAFT', 'OPENAI', 'model-x', 0,
                    100 + (random() * 900)::int, 1000, 100, 'OK', created_at
               FROM business_conversations WHERE tenant_id = $1::uuid
              ORDER BY created_at DESC, id`,
            [tenant],
          );
          // PR #205 review, N4: one learning candidate per conversation, at its own time;
          // a quarter rejected by a reviewer, the rest pending.
          await client.query(
            `INSERT INTO support_learning_candidates
               (id, tenant_id, state, title, normalized_title, body, category, confidence,
                reject_reason, conversation_id, source_outbound_id, job_id, reviewed_at,
                created_at)
             SELECT gen_random_uuid(), tenant_id,
                    CASE WHEN g.n % 4 = 1 THEN 'REJECTED' ELSE 'PENDING' END,
                    'lesson ' || id::text, 'lesson ' || id::text, 'body', 'CONNECTION', 'HIGH',
                    CASE WHEN g.n % 4 = 1 THEN 'REVIEWER' END,
                    id, gen_random_uuid(), gen_random_uuid(),
                    CASE WHEN g.n % 4 = 1 THEN created_at END, created_at
               FROM (SELECT *, row_number() OVER (ORDER BY created_at DESC, id) AS n
                       FROM business_conversations WHERE tenant_id = $1::uuid) g
              ORDER BY g.n`,
            [tenant],
          );
        }
        // One genuinely qualifying Ticket→Business return makes the cross-channel
        // escalation probe execute against the same 40,000-row escalation history.
        const {
          rows: [continuation],
        } = await client.query<{ conversation_id: string; ticket_id: string }>(
          `WITH chosen AS (
             SELECT id, tenant_id, bot_instance_id, peer_telegram_user_id, created_at
             FROM business_conversations WHERE tenant_id = $1::uuid AND chat_id = '7000100'
           ), registered AS (
             INSERT INTO customers (id, tenant_id, telegram_user_id, first_seen_at)
             SELECT gen_random_uuid(), tenant_id, peer_telegram_user_id, created_at FROM chosen RETURNING id
           ), category AS (
             INSERT INTO ticket_categories (id, tenant_id, title)
             VALUES (gen_random_uuid(), $1::uuid, 'Fixture') RETURNING id, title
           ), opened AS (
             INSERT INTO tickets
               (id, tenant_id, customer_id, bot_instance_id, category_id, category_title, opening_key,
                status, origin, created_at, closed_at, last_message_at)
             SELECT gen_random_uuid(), c.tenant_id, r.id, c.bot_instance_id, cat.id, cat.title,
                    'business-conversation:' || c.id::text || ':escalation:1', 'CLOSED', 'BUSINESS_CHAT',
                    c.created_at, c.created_at + interval '2 hours', c.created_at + interval '2 hours'
             FROM chosen c CROSS JOIN registered r CROSS JOIN category cat RETURNING id
           ) SELECT c.id AS conversation_id, t.id AS ticket_id FROM chosen c CROSS JOIN opened t`,
          [tenantA.tenantId],
        );
        await client.query(
          `UPDATE business_conversations c SET customer_id = t.customer_id, ticket_id = t.id
           FROM tickets t WHERE c.tenant_id = t.tenant_id AND c.id = $1::uuid AND t.id = $2::uuid`,
          [continuation!.conversation_id, continuation!.ticket_id],
        );
        await client.query(
          `UPDATE business_conversation_escalations SET ticket_id = $2::uuid, ticket_outcome = 'CREATED'
           WHERE conversation_id = $1::uuid AND control_epoch = 1`,
          [continuation!.conversation_id, continuation!.ticket_id],
        );
        await client.query(
          `INSERT INTO ticket_messages (id, tenant_id, ticket_id, sender_type, system_event, created_at)
           SELECT gen_random_uuid(), tenant_id, id, 'SYSTEM', 'CLOSED_BY_SUPPORT', closed_at
           FROM tickets WHERE id = $1::uuid`,
          [continuation!.ticket_id],
        );
        await client.query(
          `INSERT INTO business_messages
             (id, tenant_id, conversation_id, telegram_message_id, origin, kind, text, sent_at,
              analytics_control_epoch, analytics_same_issue_return)
           SELECT gen_random_uuid(), tenant_id, id, 1, 'INBOUND', 'TEXT', 'همون مشکل دوباره برگشت',
                  created_at + interval '3 hours', 1, true
           FROM business_conversations WHERE id = $1::uuid`,
          [continuation!.conversation_id],
        );

        for (const table of [
          'support_learning_candidates',
          'business_conversations',
          'business_conversation_escalations',
          'support_ai_jobs',
          'support_ai_runs',
        ]) {
          await client.query(`VACUUM ANALYZE ${table}`);
        }
      } finally {
        await client.query('RESET statement_timeout');
      }
    });
  }, 240_000);

  afterAll(async () => {
    await ctx?.close();
  });

  const explain = async (statement: { sql: string; params: unknown[] }): Promise<string> =>
    ctx.container.database.withClient(async (client) => {
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY OFF) ${statement.sql}`,
        statement.params,
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });

  /** The buffers the plan's top node reports, which include every node beneath it. */
  const buffersIn = (plan: string): number => {
    const match = /Buffers: shared( hit=(\d+))?( read=(\d+))?/.exec(plan);
    return match === null ? 0 : Number(match[2] ?? 0) + Number(match[4] ?? 0);
  };

  /** The statement a call sent that reads `table`, captured on its way out. */
  const statementsOf = async (call: () => Promise<unknown>, table: string, expected = 1) => {
    captured = [];
    await call();
    // The session cohort is a separate query shape with indexed correlated reads.
    const found = captured.filter(
      (one) =>
        !one.sql.trimStart().startsWith('WITH inbound AS MATERIALIZED') &&
        // Handoff quality looks up a deciding job by ID in the escalation plan below. This
        // case checks the two window-driven jobs scans independently of that point lookup.
        !(
          table === 'support_ai_jobs' && one.sql.includes('FROM business_conversation_escalations')
        ) &&
        new RegExp(`from "?${table}"?\\b`, 'i').test(one.sql),
    );
    expect(found, `no statement read ${table}`).toHaveLength(expected);
    return found;
  };
  const statementOf = async (call: () => Promise<unknown>, table: string) =>
    (await statementsOf(call, table))[0]!;

  const INBOX_INDEX = 'business_conversations_inbox_priority_idx';

  describe('the inbox', () => {
    const shapes: readonly { what: string; call: () => Promise<unknown> }[] = [
      { what: 'the first page', call: () => inbox.list(scope, { limit: 51 }) },
      {
        what: 'a later page by the three-key cursor',
        call: () =>
          inbox.list(scope, {
            limit: 51,
            before: {
              priority: 0,
              at: new Date(Date.now() - 100 * 86_400_000),
              id: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
            },
          }),
      },
      {
        what: 'the handoffs filter',
        call: () => inbox.list(scope, { state: 'HANDOFF_REQUIRED', limit: 51 }),
      },
    ];

    for (const shape of shapes) {
      it(`serves ${shape.what} from ${INBOX_INDEX}, a bounded range of one tenant`, async () => {
        const plan = await explain(await statementOf(shape.call, 'business_conversations'));
        expect(plan, `${INBOX_INDEX} is not in the plan:\n${plan}`).toContain(INBOX_INDEX);
        expect(plan, `the conversations were walked:\n${plan}`).not.toContain(
          'Seq Scan on business_conversations',
        );
        // The order is the index's: no sort of the tenant's conversations for a page.
        expect(plan, `the page was sorted:\n${plan}`).not.toMatch(
          /Sort Key: \(\(?\(?business_conversations\.state/,
        );
        /*
         * Measured on this fixture: 364 buffers for the first page of 51, 415 for a cursor
         * page and 264 for the handoffs filter (the index range, the heap rows, the
         * connection and the two per-row transcript probes); with the index dropped, the
         * first page was a Seq Scan of the tenant's 20 000 conversations and a Sort, 1 118
         * buffers. The threshold sits between with room on both sides.
         */
        expect(buffersIn(plan), `more than a page was read:\n${plan}`).toBeLessThan(700);
      }, 60_000);
    }

    it('still answers handoffs first, then newest', async () => {
      // 400 of the 20 000 wait for a person: a page of 500 crosses into the rest.
      const page = await inbox.list(scope, { limit: 500 });
      const states = page.map((item) => item.conversation.state);
      const firstOther = states.findIndex((state) => state !== 'HANDOFF_REQUIRED');
      expect(firstOther).toBeGreaterThan(0);
      expect(states.slice(firstOther)).not.toContain('HANDOFF_REQUIRED');
      const times = page.slice(firstOther).map((item) => item.activityAt.getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });
  });

  describe('the analytics', () => {
    const ticketCohort = (statement: { sql: string }) =>
      statement.sql.trimStart().startsWith('WITH cohort AS MATERIALIZED');

    const windowed: readonly { table: string; index: string; statements?: number }[] = [
      {
        table: 'business_conversation_escalations',
        index: 'business_conversation_escalations_created_idx',
        statements: 2,
      },
      { table: 'support_ai_jobs', index: 'support_ai_jobs_created_idx', statements: 2 },
      // Runs by provider and outcome, failures by class, and estimated costs by channel and route.
      { table: 'support_ai_runs', index: 'support_ai_runs_tenant_created_idx', statements: 3 },
      // PR #205 review, N4.
      {
        table: 'support_learning_candidates',
        index: 'support_learning_candidates_created_idx',
      },
    ];

    for (const shape of windowed) {
      it(`counts ${shape.table} in the window from ${shape.index}`, async () => {
        const captured = await statementsOf(
          () => analytics.read(scope, window),
          shape.table,
          shape.statements ?? 1,
        );
        const escalation = shape.table === 'business_conversation_escalations';
        const ranged = escalation
          ? captured.filter((statement) => !ticketCohort(statement))
          : captured;
        if (escalation) expect(ranged).toHaveLength(1);
        for (const statement of ranged) {
          const plan = await explain(statement);
          expect(plan, `${shape.index} is not in the plan:\n${plan}`).toContain(shape.index);
          expect(plan, `the window did not bound the scan:\n${plan}`).toMatch(
            /Index Cond:.*created_at/s,
          );
          expect(plan, `the table was walked:\n${plan}`).not.toContain(
            `Seq Scan on ${shape.table}`,
          );
          if (escalation) {
            expect(plan, `the handoff lookup walked the jobs table:\n${plan}`).not.toMatch(
              /Seq Scan on support_ai_jobs/,
            );
          }
          /*
           * A window of a month, read as a range (PR #205 review, N4). Measured on this fixture:
           * 44 buffers for escalations, 60 for jobs, 44 for runs, 23 for learning candidates.
           * Before `support_learning_candidates_created_idx`, the candidate count was an
           * index-only scan of the tenant's WHOLE review-queue index (it leads with `state`),
           * `created_at` checked entry by entry: 228 buffers, and an Index Cond that still named
           * `created_at`, which is why the bound and not the Index Cond is what catches it.
           */
          expect(buffersIn(plan), `more than the window was read:\n${plan}`).toBeLessThan(120);
        }
      }, 60_000);
    }

    it('looks up the Ticket cohort’s exact Business escalation by tenant and Ticket', async () => {
      const statements = await statementsOf(
        async () => {
          const facts = await analytics.read(scope, window);
          expect(facts.ticketOutcomes?.counts).toContainEqual({ outcome: 'REOPENED', count: 1 });
        },
        'business_conversation_escalations',
        2,
      );
      const lookup = statements.filter(ticketCohort);
      expect(lookup).toHaveLength(1);
      const plan = await explain(lookup[0]!);
      const lines = plan.split('\n');
      const escalationScan = lines.findIndex((line) =>
        /Index Scan using business_conversation_escalations_ticket_idx.*actual rows=1 loops=1/.test(
          line,
        ),
      );
      expect(escalationScan, `the scoped Ticket lookup did not run:\n${plan}`).toBeGreaterThan(-1);
      expect(
        lines[escalationScan + 1],
        `the Ticket id did not bound the scan within its tenant:\n${plan}`,
      ).toMatch(/^\s+Index Cond:.*tenant_id = t\.tenant_id.*ticket_id = t\.id/);
      expect(plan, `the handoff history was walked:\n${plan}`).not.toContain(
        'Seq Scan on business_conversation_escalations',
      );
      expect(
        buffersIn(plan),
        `the point lookup read more than the fixture's bounded evidence:\n${plan}`,
      ).toBeLessThan(120);
    }, 60_000);

    it('still counts what a plain count counts', async () => {
      const facts = await analytics.read(scope, window);
      const expected = await ctx.container.database.withClient(async (client) => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM support_ai_jobs
            WHERE tenant_id = $1::uuid AND created_at >= $2::timestamptz AND created_at < $3::timestamptz`,
          [tenantA.tenantId, window.start.toISOString(), window.end.toISOString()],
        );
        return rows[0]?.n ?? 0;
      });
      expect(expected).toBeGreaterThan(1_000);
      expect(facts.jobs.reduce((sum, row) => sum + row.count, 0)).toBe(expected);
    }, 60_000);
  });
});
