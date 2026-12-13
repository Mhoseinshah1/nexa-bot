import { randomUUID } from 'node:crypto';
import {
  systemJobActor,
  type BotInstanceId,
  type CorrelationId,
  type IdGenerator,
} from '@nexa/contracts';
import { SupportAiAttemptCapacity } from '../../apps/api/src/modules/control/support-ai/application/support-ai-attempt-capacity';
import { sql } from 'drizzle-orm';
import { aiHttpRequest } from '../../apps/api/src/infrastructure/ai/ai-http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import { DrizzleSupportAiSlotRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-slot.repository';
import { DrizzleSupportAiTicketRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-ticket.repository';
import { DrizzleSupportAiJobRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-job.repository';
import { DrizzleSupportKnowledgeRepository } from '../../apps/api/src/modules/control/support-knowledge/infrastructure/drizzle-support-knowledge.repository';
import { AudienceFixtures } from './audience-fixtures';
import { createTestContext, SEED_IDS, tenantA, tenantB, type TestContext } from './harness';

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
  // This private fixture also populates provider and tenant slots, which are installation state.
  await context.container.database.db.execute(sql`DELETE FROM support_ai_slots`);
});
afterAll(async () => context?.close());

describe('durable support assistant capacity', () => {
  it('locks only exact scoped dispatch proofs and restores the tenant role', async () => {
    const c = context.container;
    expect(await context.applicationDatabase.scopeEnforcement()).toBe('enforcing');
    const owner = claimant();
    const install = await first.acquire(
      { kind: 'DISPATCH_INSTALLATION', key: 'installation' },
      owner,
      1,
      leaseMs,
    );
    const tenant = await first.acquire(
      { kind: 'DISPATCH_TENANT', key: tenantA.tenantId },
      owner,
      1,
      leaseMs,
    );
    if (install === null || tenant === null) throw new Error('Expected the dispatch pair.');
    const pair = [install, tenant];
    expect(await c.uow.run(tenantB, (tx) => first.lockDispatch(tenantA, pair, tx))).toBe(false);
    await c.uow.run(tenantA, async (tx) => {
      expect(
        await first.lockDispatch(tenantA, [{ ...install, claimToken: randomUUID() }, tenant], tx),
      ).toBe(false);
      expect(
        await first.lockDispatch(
          tenantA,
          [
            { ...install, claimToken: '00000000-0000-0000-0000-000000000001' },
            { ...tenant, claimToken: '00000000-0000-0000-0000-000000000001' },
          ],
          tx,
        ),
      ).toBe(false);
      expect(await first.lockDispatch(tenantA, pair, tx)).toBe(true);
      expect(
        (
          await tx.tx.execute(sql`
        SELECT current_setting('role') AS role,
          current_setting('app.current_tenant_id') AS tenant,
          coalesce(current_setting('app.system_reason', true), '') AS system_reason
      `)
        ).rows,
      ).toEqual([{ role: 'none', tenant: tenantA.tenantId, system_reason: '' }]);
      await expect(
        tx.tx.transaction((savepoint) => savepoint.execute(sql`SELECT 1 FROM support_ai_slots`)),
      ).rejects.toMatchObject({ cause: { code: '42501' } });
    });
    await first.release(tenant);
    await first.release(install);
  });

  it('admits one actual attempt across two tenant scopes and releases only its own leases', async () => {
    const ids = { uuid: randomUUID } as IdGenerator;
    const key = Buffer.alloc(32, 7);
    const workerOne = new SupportAiAttemptCapacity(first, ids, key);
    const workerTwo = new SupportAiAttemptCapacity(second, ids, key);
    const simulated = 'synthetic-only-provider-key';
    let began: () => void = () => undefined;
    let settle: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const accepted = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const one = workerOne.run(tenantA, 'OPENAI', simulated, null, async (held) => {
      expect(await held()).toBe(true);
      began();
      await accepted;
      return 'answer-one';
    });
    try {
      await Promise.race([
        started,
        one.then(() => {
          throw new Error('Attempt was not admitted.');
        }),
      ]);
      const denied = await workerTwo.run(tenantB, 'OPENAI', simulated, null, async () => {
        throw new Error('A saturated attempt reached provider code.');
      });
      expect(denied).toEqual({ kind: 'UNAVAILABLE' });
      const stored = await context.container.database.db.execute(sql`
        SELECT scope_kind, scope_key FROM support_ai_slots WHERE lease_until IS NOT NULL
      `);
      expect(stored.rows.map((row) => row.scope_kind).sort()).toEqual([
        'INSTALLATION',
        'PROVIDER',
        'TENANT',
      ]);
      expect(JSON.stringify(stored.rows)).not.toContain(simulated);
    } finally {
      settle();
      expect(await one).toEqual({ kind: 'COMPLETED', value: 'answer-one' });
    }
    expect(
      await workerTwo.run(tenantB, 'OPENAI', simulated, null, async () => 'answer-two'),
    ).toEqual({ kind: 'COMPLETED', value: 'answer-two' });
  });

  it('holds parallel whole-tenant worker slots across replicas and rejects a duplicate tenant', async () => {
    const ids = { uuid: randomUUID } as IdGenerator;
    const key = Buffer.alloc(32, 7);
    const workerOne = new SupportAiAttemptCapacity(first, ids, key, 2);
    const workerTwo = new SupportAiAttemptCapacity(second, ids, key, 2);
    let resolveHold: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      resolveHold = resolve;
    });
    let resolveBeganA: () => void = () => undefined;
    const beganA = new Promise<void>((resolve) => {
      resolveBeganA = resolve;
    });
    let resolveBeganB: () => void = () => undefined;
    const beganB = new Promise<void>((resolve) => {
      resolveBeganB = resolve;
    });
    const processTenant = (began: () => void) => async (stillHeld: () => Promise<boolean>) => {
      expect(await stillHeld()).toBe(true);
      began();
      await hold;
    };
    const a = workerOne.runDispatch(tenantA, processTenant(resolveBeganA));
    await Promise.race([
      beganA,
      a.then(() => {
        throw new Error('Tenant A did not start');
      }),
    ]);
    const b = workerTwo.runDispatch(tenantB, processTenant(resolveBeganB));
    try {
      await Promise.race([
        beganB,
        b.then(() => {
          throw new Error('Tenant B did not start');
        }),
      ]);
      const denied = vi.fn(async () => {});
      await workerTwo.runDispatch(tenantA, denied);
      expect(denied).not.toHaveBeenCalled();
      const held = await context.container.database.db.execute(sql`
        SELECT count(*)::int AS n FROM support_ai_slots
        WHERE scope_kind = 'DISPATCH_INSTALLATION' AND scope_key = 'installation' AND lease_until IS NOT NULL
      `);
      expect(held.rows).toEqual([{ n: 2 }]);
    } finally {
      resolveHold();
      await Promise.all([a, b]);
    }
    const after = vi.fn(async () => {});
    await workerTwo.runDispatch(tenantA, after);
    expect(after).toHaveBeenCalledOnce();
  });

  async function enqueueTicket(tenant: typeof tenantA, botId: string, phone: string) {
    const c = context.container;
    const actor = systemJobActor('private-support-slots', 'slots' as CorrelationId);
    const fixture = new AudienceFixtures(context, tenant.tenantId);
    const customer = await fixture.customer({ telegramUserId: phone });
    await c.ticketCategories.ensureSeeded(tenant);
    const [category] = await c.ticketCategories.activeForCustomer(tenant);
    if (category === undefined) throw new Error('Expected the seeded ticket category.');
    const { ticket } = await c.tickets.openByCustomer(tenant, actor, {
      customerId: customer as never,
      botInstanceId: botId as BotInstanceId,
      categoryId: category.id,
      text: 'Synthetic due work',
      file: null,
      idempotencyKey: randomUUID(),
    });
    const job = randomUUID();
    await c.database.db.execute(sql`
      INSERT INTO support_ai_ticket_jobs (id, tenant_id, ticket_id, trigger_message_id, idempotency_key, due_at)
      SELECT ${job}, tenant_id, ticket_id, id, ${randomUUID()}, '2026-01-01'::timestamptz
      FROM ticket_messages WHERE ticket_id = ${ticket.id} AND sender_type = 'CUSTOMER'
    `);
    return job;
  }

  it('orders due tenant work across repositories using only completed dispatch stamps', async () => {
    const c = context.container;
    const a = await enqueueTicket(tenantA, SEED_IDS.botA1, '771201');
    await enqueueTicket(tenantB, SEED_IDS.botB1, '771202');
    const active = [tenantA.tenantId, tenantB.tenantId];
    expect(await first.dueTenants(active)).toEqual(active);
    await first.noteDispatch(tenantA);
    expect(await second.dueTenants(active)).toEqual([tenantB.tenantId, tenantA.tenantId]);
    expect(await second.dueTenants([tenantA.tenantId])).toEqual([tenantA.tenantId]);
    await c.database.db.execute(sql`
      UPDATE support_ai_ticket_jobs SET claimed_until = now() + interval '1 minute' WHERE id = ${a}
    `);
    expect(await second.dueTenants(active)).toEqual([tenantB.tenantId]);
  });

  it('recovers a queued ticket after the dead dispatch lease while preserving old untagged claims', async () => {
    const c = context.container;
    const now = new Date();
    const legacy = await enqueueTicket(tenantA, SEED_IDS.botA1, '771203');
    const due = await enqueueTicket(tenantA, SEED_IDS.botA1, '771204');
    const deadline = new Date(now.getTime() + 180_000);
    await c.database.db.execute(sql`
      UPDATE support_ai_ticket_jobs SET claimed_until = ${deadline.toISOString()}::timestamptz,
        attempts = 1 WHERE id = ${legacy}
    `);
    const ids = { uuid: randomUUID } as IdGenerator;
    const workerOne = new SupportAiAttemptCapacity(first, ids, Buffer.alloc(32, 7));
    const workerTwo = new SupportAiAttemptCapacity(second, ids, Buffer.alloc(32, 7));
    const jobs = new DrizzleSupportAiTicketRepository(context.applicationDatabase.db);
    const readQueue = () =>
      c.database.db.execute(sql`
      SELECT id, attempts, dispatch_claim_token, claimed_until > now() AS leased
      FROM support_ai_ticket_jobs ORDER BY id
    `);
    let markClaimed!: () => void;
    let resumeWorker!: () => void;
    const claimed = new Promise<void>((resolve) => {
      markClaimed = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      resumeWorker = resolve;
    });
    const earlier = workerOne.runDispatch(tenantA, async () => {
      const job = await c.uow.run(tenantA, (tx) => jobs.claimNext(tenantA, now, deadline, tx));
      expect(job).toMatchObject({ id: due, attempts: 1 });
      if (job === null) throw new Error('Expected the original job lease');
      markClaimed();
      await resume;
      await c.uow.run(tenantA, async (tx) => {
        expect(await jobs.lockAutoClaim(tenantA, job, tx)).toBeNull();
      });
    });
    try {
      await Promise.race([
        claimed,
        earlier.then(() => {
          throw new Error('Expected the original worker to enter dispatch');
        }),
      ]);
      const rows = (await readQueue()).rows;
      expect(rows.find(({ id }) => id === legacy)).toMatchObject({
        attempts: 1,
        dispatch_claim_token: null,
        leased: true,
      });
      const token = rows.find(({ id }) => id === due)?.['dispatch_claim_token'];
      expect(token).toEqual(expect.any(String));
      expect(await second.dueTenants([tenantA.tenantId])).toEqual([]);
      const whileLive = vi.fn(async () => {});
      await workerTwo.runDispatch(tenantA, whileLive);
      expect(whileLive).not.toHaveBeenCalled();

      // The persisted dispatch expires without any cleanup from the earlier worker.
      await c.database.db.execute(sql`
        UPDATE support_ai_slots SET lease_until = clock_timestamp() - interval '1 second'
        WHERE claim_token = ${token}
      `);
      expect(await second.dueTenants([tenantA.tenantId])).toEqual([tenantA.tenantId]);
      const newDeadline = new Date(deadline.getTime() + 1000);
      await workerTwo.runDispatch(tenantA, async () => {
        expect(
          await c.uow.run(tenantA, (tx) => jobs.claimNext(tenantA, now, newDeadline, tx)),
        ).toMatchObject({ id: due, attempts: 2 });
        expect(
          await c.uow.run(tenantA, (tx) => jobs.claimNext(tenantA, now, newDeadline, tx)),
        ).toBeNull();
      });
      const final = (await readQueue()).rows;
      expect(final.find(({ id }) => id === legacy)).toMatchObject({
        attempts: 1,
        dispatch_claim_token: null,
        leased: true,
      });
      expect(final.find(({ id }) => id === due)).toMatchObject({ attempts: 2, leased: true });
      expect(final.find(({ id }) => id === due)?.['dispatch_claim_token']).not.toBe(token);
    } finally {
      resumeWorker();
      await earlier;
    }
  });

  it.each(['a crash', 'interrupted cleanup'] as const)(
    'recovers Business and Learning claims after %s',
    async (interruption) => {
      const c = context.container;
      const db = c.database.db;
      const asApp = context.applicationDatabase.db;
      const ids = { uuid: randomUUID } as IdGenerator;
      const [connectionId, conversationId, sourceId, businessId, learningId] = Array.from(
        { length: 5 },
        () => randomUUID(),
      ) as [string, string, string, string, string];
      await db.transaction(async (tx) => {
        await tx.execute(sql`
        INSERT INTO telegram_business_connections (id, tenant_id, bot_instance_id,
          connection_id, owner_telegram_user_id, owner_user_chat_id, is_enabled, connected_at, last_confirmed_at)
        VALUES (${connectionId}, ${tenantA.tenantId}, ${SEED_IDS.botA1},
          ${connectionId}, '772000', '772000', true, now(), now())
      `);
        await tx.execute(sql`
        INSERT INTO business_conversations (id, tenant_id, bot_instance_id, owner_telegram_user_id,
          chat_id, connection_row_id, peer_telegram_user_id)
        VALUES (${conversationId}, ${tenantA.tenantId}, ${SEED_IDS.botA1},
          '772000', '772001', ${connectionId}, '772001')
      `);
        await tx.execute(sql`
        INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id,
          origin, kind, text, sent_at)
        VALUES (${sourceId}, ${tenantA.tenantId}, ${conversationId}, 1, 'HUMAN', 'TEXT', 'synthetic advice', now())
      `);
        await tx.execute(sql`
        INSERT INTO support_ai_jobs (id, tenant_id, conversation_id, kind, idempotency_key)
        VALUES (${businessId}, ${tenantA.tenantId}, ${conversationId}, 'ASSIST_DRAFT', 'business-crash')
      `);
        await tx.execute(sql`
        INSERT INTO support_learning_jobs (id, tenant_id, conversation_id, source_message_id, trigger, idempotency_key)
        VALUES (${learningId}, ${tenantA.tenantId}, ${conversationId}, ${sourceId}, 'HANDBACK', 'learning-crash')
      `);
      });
      const jobs = new DrizzleSupportAiJobRepository(asApp);
      const learning = new DrizzleSupportKnowledgeRepository(asApp);
      const workerOne = new SupportAiAttemptCapacity(first, ids, Buffer.alloc(32, 7));
      const workerTwo = new SupportAiAttemptCapacity(second, ids, Buffer.alloc(32, 7));
      const now = new Date();
      const deadline = new Date(now.getTime() + 180_000);
      const claim = (until: Date) =>
        c.uow.run(tenantA, async (tx) => ({
          business: await jobs.claimNext(tenantA, now, until, ['ASSIST_DRAFT'], tx),
          learning: (await learning.claimDue(tenantA, now, until, 1, tx))[0] ?? null,
        }));
      let priorToken: string | null = null;
      let markClaimed!: () => void;
      let resumeWorker!: () => void;
      const claimed = new Promise<void>((resolve) => {
        markClaimed = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        resumeWorker = resolve;
      });
      const earlier = workerOne.runDispatch(tenantA, async () => {
        const owned = await claim(deadline);
        expect(owned.business).toMatchObject({ id: businessId, attempts: 1 });
        expect(owned.learning).toMatchObject({ id: learningId, attempts: 1 });
        if (owned.business === null || owned.learning === null)
          throw new Error('Expected both leases');
        const { business, learning: lesson } = owned;
        priorToken = business.dispatchClaimToken ?? null;
        expect(priorToken).toEqual(expect.any(String));
        if (interruption === 'interrupted cleanup') {
          await c.uow.run(tenantA, async (tx) => {
            expect(await jobs.releaseLease(tenantA, business, null, now, tx, true)).toBe(true);
            await learning.releaseInterruptedLearningClaim(tenantA, lesson, tx);
          });
        }
        markClaimed();
        await resume;
        await c.uow.run(tenantA, async (tx) => {
          expect(await jobs.lockDraftClaim(tenantA, business, tx)).toBeNull();
          expect(await learning.lockLearningClaim(tenantA, lesson, tx)).toBeNull();
          expect(await jobs.releaseLease(tenantA, business, null, now, tx, true)).toBe(false);
          await learning.releaseInterruptedLearningClaim(tenantA, lesson, tx);
        });
      });
      try {
        await Promise.race([
          claimed,
          earlier.then(() => {
            throw new Error('Expected the original worker to enter dispatch');
          }),
        ]);
        await db.execute(sql`
        UPDATE support_ai_slots SET lease_until = clock_timestamp() - interval '1 second'
        WHERE claim_token = ${priorToken}
      `);
        const expectedAttempts = interruption === 'interrupted cleanup' ? 1 : 2;
        const replacement = vi.fn(() => claim(deadline));
        await workerTwo.runDispatch(tenantA, async () => {
          expect(await replacement()).toMatchObject({
            business: { id: businessId, attempts: expectedAttempts },
            learning: { id: learningId, attempts: expectedAttempts },
          });
          expect(await claim(deadline)).toEqual({ business: null, learning: null });
        });
        expect(replacement).toHaveBeenCalledOnce();
        resumeWorker();
        await earlier;
        const { rows } = await db.execute(sql`
        SELECT dispatch_claim_token, attempts, claimed_until > now() AS leased
        FROM support_ai_jobs WHERE id = ${businessId}
        UNION ALL
        SELECT dispatch_claim_token, attempts, claimed_until > now() AS leased
        FROM support_learning_jobs WHERE id = ${learningId}
      `);
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(
          Array.from({ length: 2 }, () =>
            expect.objectContaining({
              dispatch_claim_token: expect.any(String),
              attempts: expectedAttempts,
              leased: true,
            }),
          ),
        );
        expect(rows.every((row) => row['dispatch_claim_token'] !== priorToken)).toBe(true);
      } finally {
        resumeWorker();
        await earlier;
      }
    },
  );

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

  it('does not renew a lease that expires while its row lock is blocked', async () => {
    const acquired = await first.acquire(scope, claimant(), 1, leaseMs);
    if (acquired === null) throw new Error('Expected the original claim.');
    const database = context.container.database;
    await database.db.execute(sql`
      UPDATE support_ai_slots SET lease_until = clock_timestamp() + interval '2 seconds'
      WHERE claim_token = ${acquired.claimToken}
    `);
    let renewal: Promise<boolean> | undefined;
    await database.withClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query('SELECT slot FROM support_ai_slots WHERE claim_token = $1 FOR UPDATE', [
          acquired.claimToken,
        ]);
        renewal = first.renew(acquired, leaseMs);
        await vi.waitFor(async () => {
          // Each poll must observe the renewal backend's current query while this transaction holds the lock.
          await client.query('SELECT pg_stat_clear_snapshot()');
          const [current] = (
            await client.query(`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'
                AND query LIKE '%WITH held AS MATERIALIZED%'
                AND pid <> pg_backend_pid()
              ) AS waiting
            `)
          ).rows;
          expect(current?.waiting).toBe(true);
        });
        await client.query(
          `
          SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (lease_until - clock_timestamp()))) + 0.02)
          FROM support_ai_slots WHERE claim_token = $1
        `,
          [acquired.claimToken],
        );
      } finally {
        await client.query('ROLLBACK');
      }
    });
    expect(await renewal).toBe(false);
    expect(await second.acquire(scope, claimant(), 1, leaseMs)).not.toBeNull();
  });

  it.each(['lease loss', 'shutdown'])(
    'aborts an in-flight provider HTTP request on %s',
    async (cause) => {
      const capacity = new SupportAiAttemptCapacity(
        first,
        { uuid: randomUUID } as IdGenerator,
        Buffer.alloc(32, 7),
      );
      const aborted = vi.fn();
      const stop = new AbortController();
      const attempt = () =>
        capacity.run(
          tenantA,
          'OPENAI',
          'synthetic-only-provider-key',
          null,
          async (held, signal) => {
            let start: () => void = () => undefined;
            const started = new Promise<void>((resolve) => {
              start = resolve;
            });
            const outbound = aiHttpRequest(
              {
                url: 'https://provider.invalid',
                method: 'GET',
                headers: {},
                timeoutMs: 2000,
                signal,
              },
              async (_url, init) =>
                new Promise<Response>((_resolve, reject) => {
                  init.signal?.addEventListener(
                    'abort',
                    () => {
                      aborted();
                      reject(new Error('Synthetic aborted HTTP request.'));
                    },
                    { once: true },
                  );
                  start();
                }),
            );
            await started;
            if (cause === 'shutdown') {
              stop.abort();
            } else {
              await context.container.database.db.execute(sql`
            UPDATE support_ai_slots SET lease_until = clock_timestamp() - interval '1 second'
            WHERE scope_kind = 'INSTALLATION'
          `);
            }
            expect(await held()).toBe(false);
            expect(await outbound).toEqual({ kind: 'TIMEOUT' });
          },
        );
      if (cause === 'shutdown') {
        await capacity.runDispatch(
          tenantA,
          async () => {
            expect(await attempt()).toEqual({ kind: 'LOST' });
          },
          stop.signal,
        );
        expect(
          (
            await context.container.database.db.execute(sql`
        SELECT count(*)::int AS held FROM support_ai_slots WHERE lease_until IS NOT NULL
      `)
          ).rows,
        ).toEqual([{ held: 0 }]);
        const afterStop = vi.fn(async () => {});
        await capacity.runDispatch(tenantA, afterStop, stop.signal);
        expect(afterStop).not.toHaveBeenCalled();
      } else {
        expect(await attempt()).toEqual({ kind: 'LOST' });
      }
      expect(aborted).toHaveBeenCalledTimes(1);
    },
  );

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
