import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  SUPPORT_AI_DEFAULT_CONFIG,
  isNexaError,
  systemJobActor,
  type ActorContext,
  type BusinessBotRight,
  type CorrelationId,
  type SupportAiOutcome,
} from '@nexa/contracts';
import { SupportLearningService } from '../../apps/api/src/modules/control/support-knowledge/application/support-learning.service';
import { SupportKnowledgeService } from '../../apps/api/src/modules/control/support-knowledge/application/support-knowledge.service';
import { DrizzleSupportKnowledgeRepository } from '../../apps/api/src/modules/control/support-knowledge/infrastructure/drizzle-support-knowledge.repository';
import { DrizzleSupportAiConfigRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai.repository';
import { AssistantLoop } from '../../apps/api/src/modules/control/support-ai/application/assistant-loop';
import { SupportAiAttemptCapacity } from '../../apps/api/src/modules/control/support-ai/application/support-ai-attempt-capacity';
import { DrizzleSupportAiSlotRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-slot.repository';
import {
  DrizzleBusinessConversationRepository,
  DrizzleBusinessMessageRepository,
  DrizzleBusinessOutboundRepository,
} from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository';
import type { SupportAiRequest } from '../../apps/api/src/modules/control/support-ai/application/ports';
import { articleView } from '../../apps/api/src/surfaces/web/support-knowledge.controller';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';
import { AudienceFixtures } from './audience-fixtures';

/**
 * TB8 — controlled learning against a real database (program §29, §38; ADR-0035).
 *
 * Pinned here: nothing becomes knowledge without a reviewer's approval; reject and «edit then
 * approve»; an idempotent replay publishes once; the review permission; tenant isolation; a
 * scrubber hit in the model's output is rejected automatically and stored redacted; the
 * provider never sees the customer's data; AI OFF learns nothing; the TB3 context carries
 * approved knowledge only; duplicates merge; the per-conversation window.
 */

const BOT = SEED_IDS.botA1;
const BOT_B = SEED_IDS.botB1;
const scopeA = { ...tenantA, botInstanceId: BOT } as never;
const scopeB = { ...tenantB, botInstanceId: BOT_B } as never;

const lesson = {
  proposal: 'CANDIDATE',
  title: 'چطور لینک اشتراک را در v2rayNG وارد کنم؟',
  body: 'لینک اشتراک را از منوی «سرویس‌های من» در ربات کپی کنید، در v2rayNG علامت + را بزنید و «وارد کردن از کلیپ‌بورد» را انتخاب کنید.',
  category: 'APPS',
  tags: ['v2rayNG', 'اندروید'],
  rationale: 'این مراحل برای همه مشتریان اندروید یکسان است.',
  confidence: 'HIGH',
};

describe('controlled learning (TB8)', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let support: ActorContext;
  let ownerB: ActorContext;
  let next: SupportAiOutcome;
  let requests: (Omit<SupportAiRequest, 'model' | 'timeoutMs'> & {
    operation: string;
    protectedValues?: () => readonly string[];
  })[];
  let learning: SupportLearningService;
  let makeLearning: (repository: DrizzleSupportKnowledgeRepository) => SupportLearningService;
  /** Runs inside the provider call, between the claim and the result's transaction. */
  let beforeProvider: (() => Promise<void>) | undefined;
  let onGenerate: (() => Promise<void>) | null = null;
  let loop: AssistantLoop;
  let repo: DrizzleSupportKnowledgeRepository;
  let keySeq = 0;
  const key = (label: string) => `${label}-${Date.now()}-${(keySeq += 1)}`;
  const system = () => systemJobActor('learning-test', 'c' as CorrelationId);

  async function configure(actor: ActorContext, scope: never, mode: 'OFF' | 'ASSIST_ONLY') {
    const current = await ctx.container.supportAiConfig.view(scope, actor);
    await ctx.container.supportAiConfig.update(scope, actor, {
      idempotencyKey: key('cfg'),
      expectedVersion: current.version === 0 ? null : current.version,
      config: {
        ...SUPPORT_AI_DEFAULT_CONFIG,
        mode,
        primary: mode === 'OFF' ? null : { provider: 'OPENAI', model: 'gpt-5.5' },
      },
    });
  }

  /** A conversation with a customer question and a DELIVERED operator reply. */
  async function conversationWithReply(
    scope: never,
    bot: string,
    operator: ActorContext,
    chat: string,
    reply: string,
  ): Promise<{ conversationId: string; outboundId: string }> {
    const c = ctx.container;
    await c.businessConnections.applyReport(scope, system(), {
      idempotencyKey: key('conn'),
      botInstanceId: bot,
      report: {
        connectionId: `conn-${bot}`,
        ownerTelegramUserId: '5000001',
        ownerUserChatId: '5000001',
        isEnabled: true,
        rights: ['can_reply'] as BusinessBotRight[],
        connectedAt: new Date('2026-10-01T00:00:00Z'),
      },
    });
    const recorded = await c.businessConversations.recordMessage(scope, system(), {
      idempotencyKey: key('msg'),
      botInstanceId: bot,
      edited: false,
      message: {
        connectionId: `conn-${bot}`,
        chatId: chat,
        chatType: 'private',
        messageId: 11,
        fromUserId: chat,
        senderBusinessBotId: null,
        isFromOffline: false,
        sentAt: new Date(),
        editedAt: null,
        kind: 'TEXT',
        text: 'سلام، شماره من ۰۹۱۲۱۲۳۴۵۶۷ است؛ لینک را کجا وارد کنم؟',
        photo: null,
      },
    });
    const conversationId = recorded!.conversationId;
    const row = await c.businessConversations.send(scope, operator, {
      conversationId,
      idempotencyKey: key('send'),
      text: reply,
    });
    await c.database.db.execute(
      sql`UPDATE business_outbound_messages SET state = 'DELIVERED', resolved_at = now(), telegram_message_id = 900 WHERE id = ${row.id}`,
    );
    return { conversationId, outboundId: row.id };
  }

  async function handBack(scope: never, operator: ActorContext, conversationId: string) {
    await ctx.container.businessConversations.resume(scope, operator, {
      conversationId,
      idempotencyKey: key('resume'),
    });
  }

  async function jobCount(): Promise<number> {
    const rows = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM support_learning_jobs`,
    );
    return (rows.rows[0] as { n: number }).n;
  }

  /**
   * A8: the context carries only knowledge the query MATCHES, so the probe asks with every title
   * these tests publish — and with the titles of the articles that must stay out (off, gone), so
   * an article missing from the answer is missing because of its state, never for want of a
   * matching word.
   */
  const EVERY_TITLE =
    'چطور لینک اشتراک v2rayNG وارد کردن سیاست بازگشت وجه تماس کارت واریز پرداخت پشتیبانی live draft off gone';
  async function knowledgeInContext(scope: never) {
    const built = await ctx.container.supportContext.build(scope, null, { query: EVERY_TITLE });
    return built.payload.knowledge.filter((entry) => entry.source === 'KNOWLEDGE');
  }

  function asContent(row: {
    title: string;
    body: string;
    category: string;
    tags: readonly string[];
  }) {
    return { title: row.title, body: row.body, category: row.category, tags: [...row.tags] };
  }

  async function expectCode(promise: Promise<unknown>, code: string) {
    try {
      await promise;
    } catch (error) {
      expect(isNexaError(error) ? error.code : error).toBe(code);
      return;
    }
    throw new Error(`expected ${code}, nothing was thrown`);
  }

  beforeEach(async () => {
    ctx ??= await createTestContext();
    await ctx.reset();
    const c = ctx.container;
    owner = adminActorFor(
      await createAdmin(c, tenantA, { username: 'owner', roleKeys: ['owner'] }),
    );
    support = adminActorFor(
      await createAdmin(c, tenantA, { username: 'support1', roleKeys: ['support'] }),
    );
    ownerB = adminActorFor(
      await createAdmin(c, tenantB, { username: 'ownerb', roleKeys: ['owner'] }),
    );
    await configure(owner, tenantA as never, 'ASSIST_ONLY');
    next = {
      outcome: 'OK',
      output: lesson,
      usage: { inputTokens: 1, outputTokens: 1 },
      model: 'gpt-5.5',
    };
    requests = [];
    onGenerate = null;
    beforeProvider = undefined;
    repo = new DrizzleSupportKnowledgeRepository(c.database.db);
    makeLearning = (repository) =>
      new SupportLearningService({
        repository,
        configs: new DrizzleSupportAiConfigRepository(c.database.db),
        privacy: c.supportContext,
        chain: {
          generate: async (_scope, input) => {
            await beforeProvider?.();
            const stopped = await input.recheckAutoJob?.();
            if (stopped === 'GONE' || stopped === 'INACTIVE') {
              return {
                outcome: { outcome: 'TEMPORARY', code: 'support_ai.auto_job_stopped' },
                step: null,
                attempts: 0,
                exhausted: 'AUTO_JOB_STOPPED',
                autoJobStop: stopped,
                imagesSent: 0,
                sight: { seen: [], unseen: new Map() },
              };
            }
            requests.push({
              ...input.request,
              operation: input.operation,
              ...(input.protectedValues === undefined
                ? {}
                : { protectedValues: input.protectedValues }),
            });
            if (onGenerate !== null) await onGenerate();
            return {
              outcome: next,
              step: { provider: 'OPENAI', model: 'gpt-5.5' },
              attempts: 1,
              exhausted: null,
              imagesSent: 0,
              sight: { seen: [], unseen: new Map() },
            };
          },
        },
        conversations: new DrizzleBusinessConversationRepository(c.database.db),
        messages: new DrizzleBusinessMessageRepository(c.database.db),
        outbound: new DrizzleBusinessOutboundRepository(c.database.db),
        guard: c.guard,
        uow: c.uow,
        audit: c.audit,
        opsLog: c.opsLogWriter,
        sessions: c.sessions,
        idempotency: c.idempotency,
        scopeActivity: c.tenants,
        clock: c.clock,
        ids: c.ids,
      });
    learning = makeLearning(repo);
    loop = new AssistantLoop(
      {
        claimNext: async () => null,
        produce: async () => 'GONE' as const,
        abandon: async () => 'GONE' as const,
        purgeExpired: async () => 0,
      },
      {
        learning,
        scope: () => scopeA,
        intervalMs: 1000,
        now: () => c.clock.now(),
        logger: c.logger,
      },
    );
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function pendingCandidate(
    text = 'سلام. لینک را از «سرویس‌های من» کپی کنید و در v2rayNG با + وارد کنید.',
  ) {
    const { conversationId } = await conversationWithReply(scopeA, BOT, support, '7000001', text);
    await handBack(scopeA, support, conversationId);
    expect(await jobCount()).toBe(1);
    await loop.tick();
    const [candidate] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    return { candidate: candidate!, conversationId };
  }

  it('keeps temporary incident and internal note replies out of durable knowledge, before extraction', async () => {
    await pendingCandidate('سرورهای آلمان فعلاً مشکل دارند و داریم بررسی می‌کنیم.');
    expect(requests).toHaveLength(0);
    expect(await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
  });
  it('drops a temporary status invented by an extractor', async () => {
    next = {
      ...next,
      output: { ...lesson, body: 'اختلال ایرانسل رفع شده است.' },
    } as SupportAiOutcome;
    await pendingCandidate();
    expect(requests).toHaveLength(1);
    expect(await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
  });

  it('a handback learns a PENDING candidate, and nothing is knowledge until it is approved', async () => {
    const { candidate } = await pendingCandidate();
    expect(candidate).toMatchObject({
      state: 'PENDING',
      title: lesson.title,
      category: 'APPS',
      confidence: 'HIGH',
      sourceCount: 1,
    });
    expect(await ctx.container.supportKnowledge.listArticles(tenantA, owner, {})).toEqual([]);
    expect(await knowledgeInContext(tenantA as never)).toEqual([]);
    // A candidate is never reachable by the agent's retrieval, whatever its state.
    expect(await repo.activeForContext(tenantA, 20)).toEqual([]);
  });

  it.each(['before egress', 'after provider output'])(
    'losing the dispatch lease %s releases Learning work for one reclaim',
    async (when) => {
      const c = ctx.container;
      const source = await conversationWithReply(
        scopeA,
        BOT,
        support,
        '7000001',
        'در تنظیمات برنامه اتصال را دوباره بررسی کنید.',
      );
      await handBack(scopeA, support, source.conversationId);
      const capacity = new SupportAiAttemptCapacity(
        new DrizzleSupportAiSlotRepository(ctx.applicationDatabase.db),
        c.ids,
        new Uint8Array(32),
      );
      let counts = {};
      await capacity.runDispatch(tenantA, async () => {
        const expire = () =>
          c.database.db.execute(sql`
        UPDATE support_ai_slots SET lease_until = clock_timestamp() - interval '1 second'
        WHERE scope_kind = 'DISPATCH_TENANT' AND scope_key = ${tenantA.tenantId}
      `);
        if (when === 'before egress') {
          // Do not renew or check the slot in the test. The egress callback must
          // discover its loss even before the background heartbeat.
          beforeProvider = async () => {
            await expire();
          };
        } else {
          onGenerate = async () => {
            await expire();
          };
        }
        const now = c.clock.now();
        counts = await learning.runDue(scopeA, {
          now,
          leaseUntil: new Date(now.getTime() + 60_000),
          limit: 1,
        });
      });
      expect(counts).toEqual({ learning_gone: 1 });
      const priorCalls = when === 'after provider output' ? 1 : 0;
      expect(requests).toHaveLength(priorCalls);
      expect(await c.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
      expect(
        (
          await c.database.db.execute(sql`
      SELECT state, attempts, claimed_until FROM support_learning_jobs
    `)
        ).rows,
      ).toEqual([{ state: 'QUEUED', attempts: 0, claimed_until: null }]);
      beforeProvider = undefined;
      onGenerate = null;
      await capacity.runDispatch(tenantA, async () => {
        const now = c.clock.now();
        expect(
          await learning.runDue(scopeA, {
            now,
            leaseUntil: new Date(now.getTime() + 60_000),
            limit: 1,
          }),
        ).toEqual({ learning_candidate_created: 1 });
      });
      expect(requests).toHaveLength(priorCalls + 1);
      expect(await c.supportKnowledge.listCandidates(tenantA, owner, {})).toHaveLength(1);
    },
  );

  it('the provider never reads the customer’s phone, and the job ran as LEARNING_EXTRACT', async () => {
    await pendingCandidate();
    expect(requests).toHaveLength(1);
    const text = JSON.stringify(requests[0]);
    expect(text).not.toMatch(/0912|۰۹۱۲|1234567|۱۲۳۴۵۶۷/u);
    expect(text).toContain('[REDACTED:PHONE]');
    expect(requests[0]?.operation).toBe('LEARNING_EXTRACT');
  });

  it('shows a related approved body only to the reviewer and keeps it independent of approval', async () => {
    const knowledge = ctx.container.supportKnowledge;
    const article = await knowledge.createArticle(tenantA, owner, {
      idempotencyKey: key('comparison-approved'),
      publish: true,
      content: { title: 'اتصال سریع در اندروید', body: lesson.body, category: 'APPS', tags: [] },
    });
    await knowledge.createArticle(tenantA, owner, {
      idempotencyKey: key('comparison-draft'),
      publish: false,
      content: { title: 'پیش‌نویس خصوصی', body: lesson.body, category: 'APPS', tags: [] },
    });
    const { candidate } = await pendingCandidate();
    await expectCode(
      knowledge.comparison(tenantA, support, candidate.id),
      'platform.permission_denied',
    );
    expect(await knowledge.comparison(tenantB, ownerB, candidate.id)).toBeNull();
    expect(candidate).toMatchObject({
      relatedArticleId: article.id,
      contradictionFlag: false,
      replacesArticleId: null,
    });
    expect(await knowledge.comparison(tenantA, owner, candidate.id)).toMatchObject({
      articleId: article.id,
      differentApp: false,
    });
    const accepted = await knowledge.approveCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('comparison-approve'),
      expectedVersion: candidate.version,
      edit: null,
    });
    expect(accepted.articleId).not.toBe(article.id);
    expect(
      (await knowledge.listArticles(tenantA, owner, { state: 'APPROVED' })).find(
        (entry) => entry.id === article.id,
      )?.revision,
    ).toBe(article.revision);
    expect(await knowledge.comparison(tenantA, owner, candidate.id)).toBeNull();
  });

  it('approve publishes ONE article with revision 1, the context carries it, and a replay publishes once', async () => {
    const { candidate } = await pendingCandidate();
    const body = { idempotencyKey: key('approve'), expectedVersion: candidate.version, edit: null };
    const approved = await ctx.container.supportKnowledge.approveCandidate(
      tenantA,
      owner,
      candidate.id,
      body,
    );
    const replay = await ctx.container.supportKnowledge.approveCandidate(
      tenantA,
      owner,
      candidate.id,
      body,
    );
    expect(approved.state).toBe('APPROVED');
    expect(replay.articleId).toBe(approved.articleId);
    const articles = await ctx.container.supportKnowledge.listArticles(tenantA, owner, {});
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      source: 'LEARNED',
      state: 'APPROVED',
      revision: 1,
      title: lesson.title,
    });
    const revisions = await ctx.container.supportKnowledge.revisions(
      tenantA,
      owner,
      articles[0]!.id,
    );
    expect(revisions).toMatchObject([{ revision: 1, origin: 'CANDIDATE' }]);
    expect(await knowledgeInContext(tenantA as never)).toEqual([
      { alias: 'K1', source: 'KNOWLEDGE', question: lesson.title, answer: lesson.body },
    ]);
    // A second decision under a new key is refused: the candidate is no longer PENDING.
    await expectCode(
      ctx.container.supportKnowledge.rejectCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('reject'),
        expectedVersion: approved.version,
      }),
      'support_knowledge.not_in_state',
    );
    const audits = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'support_knowledge.candidate.approve' AND result = 'SUCCESS'`,
    );
    expect((audits.rows[0] as { n: number }).n).toBe(1);
  });

  it('edit then approve publishes the EDITED text; reject publishes nothing', async () => {
    const { candidate } = await pendingCandidate();
    const edit = {
      title: 'وارد کردن لینک اشتراک در v2rayNG',
      body: 'در ربات «سرویس‌های من» را باز کنید، لینک را کپی کنید و در برنامه با + وارد کنید.',
      category: 'APPS' as const,
      tags: ['v2rayNG'],
    };
    await ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('approve'),
      expectedVersion: candidate.version,
      edit,
    });
    expect(await knowledgeInContext(tenantA as never)).toEqual([
      { alias: 'K1', source: 'KNOWLEDGE', question: edit.title, answer: edit.body },
    ]);

    // A second lesson, rejected: no article, no context entry.
    next = {
      ...next,
      output: { ...lesson, title: 'سیاست بازگشت وجه چیست؟', body: 'پاسخ عمومی.' },
    } as SupportAiOutcome;
    const second = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000002',
      'پاسخ عمومی درباره قوانین.',
    );
    await handBack(scopeA, support, second.conversationId);
    await loop.tick();
    const pending = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {
      state: 'PENDING',
    });
    expect(pending).toHaveLength(1);
    const rejected = await ctx.container.supportKnowledge.rejectCandidate(
      tenantA,
      owner,
      pending[0]!.id,
      {
        idempotencyKey: key('reject'),
        expectedVersion: pending[0]!.version,
        note: 'یک تصمیم موردی بود',
      },
    );
    expect(rejected).toMatchObject({
      state: 'REJECTED',
      rejectReason: 'REVIEWER',
      articleId: null,
    });
    expect(await ctx.container.supportKnowledge.listArticles(tenantA, owner, {})).toHaveLength(1);
  });

  it('a stale version is refused and publishes nothing', async () => {
    const { candidate } = await pendingCandidate();
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version + 1,
        edit: null,
      }),
      'support_knowledge.version_conflict',
    );
    expect(await ctx.container.supportKnowledge.listArticles(tenantA, owner, {})).toEqual([]);
  });

  it('an approval whose text still holds personal data is refused, edited or not', async () => {
    const { candidate } = await pendingCandidate();
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version,
        edit: { title: 'تماس', body: 'با ۰۹۱۲۱۲۳۴۵۶۷ تماس بگیرید', category: 'GENERAL', tags: [] },
      }),
      'support_knowledge.sensitive_content',
    );
    expect(await ctx.container.supportKnowledge.listArticles(tenantA, owner, {})).toEqual([]);
  });

  it('a scrubber hit in the model’s output is rejected automatically and stored redacted', async () => {
    next = {
      ...next,
      output: {
        ...lesson,
        title: 'کارت برای واریز',
        body: 'مبلغ را به کارت ۶۰۳۷-۹۹۱۲-۳۴۵۶-۷۸۹۰ واریز و به @pay_admin1 خبر دهید.',
      },
    } as SupportAiOutcome;
    await pendingCandidate();
    const [candidate] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(candidate).toMatchObject({
      state: 'REJECTED',
      rejectReason: 'SENSITIVE_CONTENT',
      sensitiveKinds: ['CARD', 'USERNAME'],
      articleId: null,
      relatedArticleId: null,
      contradictionFlag: false,
    });
    const raw = await ctx.container.database.db.execute(
      sql`SELECT title, body, rationale, tags::text AS tags, source_refs::text AS refs FROM support_learning_candidates`,
    );
    expect(JSON.stringify(raw.rows)).not.toMatch(/6037|۶۰۳۷|pay_admin1/u);
    const job = await ctx.container.database.db.execute(
      sql`SELECT outcome FROM support_learning_jobs`,
    );
    expect(job.rows).toEqual([{ outcome: 'auto_rejected' }]);
    expect(await knowledgeInContext(tenantA as never)).toEqual([]);
  });

  it.each([
    ['fixtureaccount72', 'fixture . account–۷۲'],
    ['حسن زاده', 'حسن\u200Cزاده'],
  ])(
    'passes scoped known values only to the egress guard and rejects them in a proposed lesson (%s)',
    async (secret, rendered) => {
      const fixtures = new AudienceFixtures(ctx, tenantA.tenantId);
      const customer = await fixtures.customer({ telegramUserId: '7000001' });
      await ctx.container.database.db.execute(
        sql`UPDATE customers SET last_name = ${secret} WHERE id = ${customer}`,
      );
      next = {
        ...next,
        output: { ...lesson, body: `هشدار: ${rendered}` },
      } as SupportAiOutcome;

      const { candidate } = await pendingCandidate();
      expect(requests[0]?.protectedValues?.()).toContain(secret);
      expect(JSON.stringify(requests[0])).not.toContain(secret);
      expect(candidate).toMatchObject({ state: 'REJECTED', rejectReason: 'SENSITIVE_CONTENT' });
      expect(JSON.stringify(candidate)).not.toContain(secret);
      expect(JSON.stringify(candidate)).not.toContain(rendered);
    },
  );

  it('screens configured support handles for an unlinked conversation', async () => {
    const handle = 'fixtureNexaHelp';
    await ctx.container.settingsService.set(tenantA, owner, {
      idempotencyKey: key('accounts'),
      key: 'support.accounts',
      value: [`@${handle}`],
      expectedVersion: null,
    });
    next = {
      ...next,
      output: { ...lesson, body: `اطلاعات تماس: ${handle}` },
    } as SupportAiOutcome;

    const { candidate } = await pendingCandidate();
    expect(requests[0]?.protectedValues?.()).toEqual(
      expect.arrayContaining([`@${handle}`, handle]),
    );
    expect(candidate).toMatchObject({ state: 'REJECTED', rejectReason: 'SENSITIVE_CONTENT' });
    expect(JSON.stringify(candidate)).not.toContain(handle);
  });

  it('does not send the captured learning transcript after a concurrent link', async () => {
    const c = ctx.container;
    const chat = '7000007';
    const lateText = 'lateFixtureAccount72';
    const { conversationId } = await conversationWithReply(scopeA, BOT, support, chat, 'آزمایش');
    await handBack(scopeA, support, conversationId);
    const load = c.supportContext.protectedValuesForCustomer.bind(c.supportContext);
    const observe = vi.spyOn(c.supportContext, 'protectedValuesForCustomer');
    observe.mockImplementationOnce(async (scope, customerId) => {
      expect(customerId).toBeNull();
      const fixtures = new AudienceFixtures(ctx, tenantA.tenantId);
      const customer = await fixtures.customer({ telegramUserId: chat });
      await c.database.db.execute(
        sql`UPDATE customers SET last_name = ${lateText} WHERE id = ${customer}`,
      );
      await c.businessConversations.recordMessage(scopeA, system(), {
        idempotencyKey: key('msg'),
        botInstanceId: BOT,
        edited: false,
        message: {
          connectionId: `conn-${BOT}`,
          chatId: chat,
          chatType: 'private',
          messageId: 32,
          fromUserId: chat,
          senderBusinessBotId: null,
          isFromOffline: false,
          sentAt: new Date(),
          editedAt: null,
          kind: 'TEXT',
          text: lateText,
          photo: null,
        },
      });
      const current = await new DrizzleBusinessConversationRepository(c.database.db).findById(
        scopeA,
        conversationId,
      );
      expect(current?.customerId).toBe(customer);
      return load(scope, customerId);
    });
    try {
      await loop.tick();
      expect(observe).toHaveBeenCalledOnce();
      expect(requests).toEqual([]);
    } finally {
      observe.mockRestore();
    }
  });

  it('AI OFF: a handback enqueues nothing, a proposal is refused, and a queued job extracts nothing', async () => {
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000003',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    await configure(owner, tenantA as never, 'OFF');
    await handBack(scopeA, support, conversationId);
    expect(await jobCount()).toBe(0);
    await expectCode(
      learning.propose(tenantA, support, conversationId, { idempotencyKey: key('p'), outboundId }),
      'support_knowledge.ai_off',
    );
    // Queued while ON, produced after OFF: dropped, and the provider is never asked.
    await configure(owner, tenantA as never, 'ASSIST_ONLY');
    await learning.propose(tenantA, support, conversationId, {
      idempotencyKey: key('p'),
      outboundId,
    });
    await configure(owner, tenantA as never, 'OFF');
    await loop.tick();
    expect(requests).toHaveLength(0);
    const job = await ctx.container.database.db.execute(
      sql`SELECT state, outcome FROM support_learning_jobs`,
    );
    expect(job.rows).toEqual([{ state: 'DONE', outcome: 'dropped_mode' }]);
  });

  it('an explicit proposal is idempotent on the reply, and the 24-hour window refuses a second', async () => {
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000004',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    const first = await learning.propose(tenantA, support, conversationId, {
      idempotencyKey: key('p'),
      outboundId,
    });
    const again = await learning.propose(tenantA, support, conversationId, {
      idempotencyKey: key('p'),
      outboundId,
    });
    expect(again.id).toBe(first.id);
    // The handback of the same reply coincides with the proposal's job.
    await handBack(scopeA, support, conversationId);
    expect(await jobCount()).toBe(1);
    // Another reply in the same conversation within 24 hours: refused.
    const row = await ctx.container.businessConversations.send(scopeA, support, {
      conversationId,
      idempotencyKey: key('send'),
      text: 'یک پاسخ دیگر',
    });
    await ctx.container.database.db.execute(
      sql`UPDATE business_outbound_messages SET state = 'DELIVERED', resolved_at = now(), telegram_message_id = 901 WHERE id = ${row.id}`,
    );
    await expectCode(
      learning.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        outboundId: row.id,
      }),
      'support_knowledge.learning_rate_limited',
    );
  });

  it('only a DELIVERED reply an operator wrote, in that conversation, can be proposed', async () => {
    const { conversationId } = await conversationWithReply(scopeA, BOT, support, '7000005', 'پاسخ');
    const pending = await ctx.container.businessConversations.send(scopeA, support, {
      conversationId,
      idempotencyKey: key('send'),
      text: 'هنوز ارسال نشده',
    });
    await expectCode(
      learning.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        outboundId: pending.id,
      }),
      'support_knowledge.source_not_eligible',
    );
    await expectCode(
      learning.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        outboundId: '01900000-0000-7000-8000-0000000000ff',
      }),
      'support_knowledge.source_not_eligible',
    );
  });

  it('PR-2: a lesson proposed again merges only into a PENDING one; after a rejection it is new', async () => {
    const { candidate } = await pendingCandidate();
    // Same lesson from another conversation, worded with Arabic letters and punctuation, while
    // the first is still PENDING: one candidate, two sources.
    next = {
      ...next,
      output: { ...lesson, title: `${lesson.title.replace('ی', 'ي')}!!` },
    } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000006', 'همان پاسخ.');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    let all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ state: 'PENDING', sourceCount: 2 });
    // Rejected, then proposed again: the rejection was about THAT text — a new candidate for a
    // reviewer, never silently merged into the rejection (it used to be).
    await ctx.container.supportKnowledge.rejectCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('reject'),
      expectedVersion: all[0]!.version,
    });
    const third = await conversationWithReply(scopeA, BOT, support, '7000007', 'باز همان پاسخ.');
    await handBack(scopeA, support, third.conversationId);
    await loop.tick();
    all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all.map((row) => [row.state, row.sourceCount, row.replacesArticleId]).sort()).toEqual([
      ['PENDING', 1, null],
      ['REJECTED', 2, null],
    ]);
    const job = await ctx.container.database.db.execute(
      sql`SELECT outcome FROM support_learning_jobs ORDER BY created_at DESC LIMIT 1`,
    );
    expect(job.rows).toEqual([{ outcome: 'candidate_created' }]);
  });

  it('PR-2 «جایگزین پاسخ تأییدشده»: an approved lesson proposed again replaces its article', async () => {
    const { candidate } = await pendingCandidate();
    const approved = await ctx.container.supportKnowledge.approveCandidate(
      tenantA,
      owner,
      candidate.id,
      { idempotencyKey: key('approve'), expectedVersion: candidate.version, edit: null },
    );
    next = {
      ...next,
      output: { ...lesson, body: `${lesson.body} سپس برنامه را یک بار ببندید و باز کنید.` },
    } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000008', 'پاسخ تازه.');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    const all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    const replacement = all.find((row) => row.state === 'PENDING')!;
    expect(replacement).toMatchObject({ replacesArticleId: approved.articleId, assisted: false });
    await ctx.container.supportKnowledge.approveCandidate(tenantA, owner, replacement.id, {
      idempotencyKey: key('approve2'),
      expectedVersion: replacement.version,
      edit: null,
    });
    // One article, revision 2, with the new text — never a second copy.
    const articles = await ctx.container.supportKnowledge.listArticles(tenantA, owner, {});
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      id: approved.articleId,
      revision: 2,
      body: `${lesson.body} سپس برنامه را یک بار ببندید و باز کنید.`,
    });
  });

  it('the model declining, or an invalid output, creates no candidate', async () => {
    next = {
      ...next,
      output: { ...lesson, proposal: 'NONE', title: '', body: '' },
    } as SupportAiOutcome;
    await pendingCandidate().catch(() => undefined);
    next = { ...next, output: { ...lesson, extra: 'x' } } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000007', 'پاسخ');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    const jobs = await ctx.container.database.db.execute(
      sql`SELECT state, outcome FROM support_learning_jobs ORDER BY created_at`,
    );
    expect(jobs.rows).toEqual([
      { state: 'DONE', outcome: 'declined' },
      { state: 'FAILED', outcome: 'output_invalid' },
    ]);
    expect(await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
  });

  it('permissions: support views and proposes but cannot review; the denial is audited', async () => {
    const { candidate } = await pendingCandidate();
    expect(await ctx.container.supportKnowledge.listCandidates(tenantA, support, {})).toHaveLength(
      1,
    );
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantA, support, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version,
        edit: null,
      }),
      'platform.permission_denied',
    );
    await expectCode(
      ctx.container.supportKnowledge.createArticle(tenantA, support, {
        idempotencyKey: key('create'),
        content: { title: 't', body: 'b', category: 'GENERAL', tags: [] },
        publish: true,
      }),
      'platform.permission_denied',
    );
    const denied = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'support_knowledge.candidate.approve' AND result = 'DENIED'`,
    );
    expect((denied.rows[0] as { n: number }).n).toBe(1);
    expect(await ctx.container.supportKnowledge.listArticles(tenantA, owner, {})).toEqual([]);
  });

  it('tenant isolation: another tenant cannot see, approve or read tenant A’s knowledge', async () => {
    const { candidate } = await pendingCandidate();
    expect(await ctx.container.supportKnowledge.listCandidates(tenantB, ownerB, {})).toEqual([]);
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantB, ownerB, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version,
        edit: null,
      }),
      'support_knowledge.candidate_not_found',
    );
    await ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('approve'),
      expectedVersion: candidate.version,
      edit: null,
    });
    expect(await knowledgeInContext(tenantA as never)).toHaveLength(1);
    expect(await knowledgeInContext(tenantB as never)).toEqual([]);
    expect(await ctx.container.supportKnowledge.listArticles(tenantB, ownerB, {})).toEqual([]);
    void scopeB;
  });

  it('D2: the relevant article reaches the context though it is the oldest of 25 long ones', async () => {
    const k = ctx.container.supportKnowledge;
    const long = (topic: string) => {
      let body = topic;
      while (body.length < 1800) body += ' این راهنما مراحل را برای مشتری یکی‌یکی توضیح می‌دهد.';
      return body.slice(0, 1800);
    };
    // The connection article first: every later one is newer, so "newest 20" left it out.
    await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: {
        title: 'سرویس وصل نمی‌شود',
        body: long('اگر سرویس وصل نمی‌شود برنامه را ببندید'),
        category: 'CONNECTION',
        tags: ['اتصال'],
      },
      publish: true,
    });
    for (let i = 0; i < 24; i += 1) {
      await k.createArticle(tenantA, owner, {
        idempotencyKey: key('c'),
        content: {
          title: `راهنمای شماره ${String(i)} درباره خرید و تمدید`,
          body: long(`خرید و تمدید ${String(i)}`),
          category: 'GENERAL',
          tags: [],
        },
        publish: true,
      });
    }
    const built = await ctx.container.supportContext.build(tenantA as never, null, {
      query: 'سلام، سرویس من وصل نمیشه',
    });
    expect(built.knowledgeAvailable).toBe(25);
    expect(built.payload.knowledge[0]?.question).toBe('سرویس وصل نمی‌شود');
    // 25 × ~3.6 KB never fit 16 KB: the budget cut happened, and the reserve held.
    expect(built.payload.knowledge.length).toBeGreaterThanOrEqual(1);
    expect(built.payload.knowledge.length).toBeLessThan(25);
  });

  it('a draft, a disabled and a retired article never reach the context; an edit is a new revision', async () => {
    const k = ctx.container.supportKnowledge;
    const content = (title: string) => ({
      title,
      body: `${title} body`,
      category: 'GENERAL' as const,
      tags: [],
    });
    const draft = await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: content('draft'),
      publish: false,
    });
    const live = await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: content('live'),
      publish: true,
    });
    const off = await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: content('off'),
      publish: true,
    });
    const gone = await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: content('gone'),
      publish: true,
    });
    await k.setEnabled(tenantA, owner, off.id, {
      idempotencyKey: key('e'),
      expectedVersion: off.version,
      enabled: false,
    });
    await k.retireArticle(tenantA, owner, gone.id, {
      idempotencyKey: key('r'),
      expectedVersion: gone.version,
    });
    expect(draft).toMatchObject({ state: 'DRAFT', revision: 0 });
    expect((await knowledgeInContext(tenantA as never)).map((e) => e.question)).toEqual(['live']);

    const edited = await k.updateArticle(tenantA, owner, live.id, {
      idempotencyKey: key('u'),
      expectedVersion: live.version,
      content: content('live v2'),
    });
    expect(edited).toMatchObject({ revision: 2, version: 2 });
    expect((await k.revisions(tenantA, owner, live.id)).map((r) => [r.revision, r.title])).toEqual([
      [2, 'live v2'],
      [1, 'live'],
    ]);
    // Editing a draft publishes nothing; publishing it does.
    const draftEdited = await k.updateArticle(tenantA, owner, draft.id, {
      idempotencyKey: key('u'),
      expectedVersion: draft.version,
      content: content('draft v2'),
    });
    expect(draftEdited).toMatchObject({ state: 'DRAFT', revision: 0 });
    expect(await k.revisions(tenantA, owner, draft.id)).toEqual([]);
    await k.publishArticle(tenantA, owner, draft.id, {
      idempotencyKey: key('p'),
      expectedVersion: draftEdited.version,
    });
    expect((await knowledgeInContext(tenantA as never)).map((e) => e.question).sort()).toEqual([
      'draft v2',
      'live v2',
    ]);
    // A stale editor is refused rather than overwriting.
    await expectCode(
      k.updateArticle(tenantA, owner, live.id, {
        idempotencyKey: key('u'),
        expectedVersion: live.version,
        content: content('lost'),
      }),
      'support_knowledge.version_conflict',
    );
    // Revisions are append-only, in the database.
    const refused = await ctx.container.database.db
      .execute(sql`UPDATE support_knowledge_revisions SET title = 'x'`)
      .then(
        () => null,
        (error: unknown) => error as { cause?: { message?: string } },
      );
    expect(refused?.cause?.message).toMatch(/append-only/u);
  });

  it('a NEAR duplicate (trigram) merges too, without the exact-title backstop', async () => {
    await pendingCandidate();
    next = {
      ...next,
      output: { ...lesson, title: `${lesson.title} لطفا` },
    } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000008', 'همان پاسخ.');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    const all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ title: lesson.title, sourceCount: 2 });
  });

  it('links a clean same-body lesson under a different title and keeps a sensitive one rejected', async () => {
    const { candidate } = await pendingCandidate();
    next = { ...next, output: { ...lesson, title: 'تنظیمات دستگاه مشتری' } } as SupportAiOutcome;
    const clean = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000018',
      'پاسخ راهنما دوباره ارائه شد.',
    );
    await handBack(scopeA, support, clean.conversationId);
    await loop.tick();
    let all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toMatchObject([{ id: candidate.id, state: 'PENDING', sourceCount: 2 }]);

    next = {
      ...next,
      output: { ...lesson, body: `${lesson.body} password is synthetic-test-value987` },
    } as SupportAiOutcome;
    const sensitive = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000019',
      'یک پاسخ دیگر در گفت‌وگو.',
    );
    await handBack(scopeA, support, sensitive.conversationId);
    await loop.tick();
    all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toHaveLength(2);
    expect(all.find((entry) => entry.id === candidate.id)).toMatchObject({
      state: 'PENDING',
      sourceCount: 2,
    });
    expect(all.find((entry) => entry.state === 'REJECTED')).toMatchObject({
      rejectReason: 'SENSITIVE_CONTENT',
      sourceCount: 1,
      relatedArticleId: null,
    });
  });

  it('keeps distinct advice when similar instructions have opposite meaning', async () => {
    const body =
      'Do not enable automatic reconnect when the network changes. Check the connection.';
    next = { ...next, output: { ...lesson, body } } as SupportAiOutcome;
    const { candidate } = await pendingCandidate();
    next = {
      ...next,
      output: {
        ...lesson,
        title: 'تنظیمات دستگاه مشتری',
        body: body.replace('Do not enable', 'Enable'),
      },
    } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000098', 'راهنمای اتصال.');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    const pending = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {
      state: 'PENDING',
    });
    expect(pending).toHaveLength(2);
    expect(pending.find((entry) => entry.id === candidate.id)).toMatchObject({ sourceCount: 1 });
    expect(pending.find((entry) => entry.id !== candidate.id)).toMatchObject({ sourceCount: 1 });
  });

  it.each(['approve', 'purge'] as const)(
    'keeps a fresh same-body source separate if the original changes after the read (%s)',
    async (action) => {
      const { candidate } = await pendingCandidate();
      const knowledge = ctx.container.supportKnowledge;
      let approvedArticleId: string | null = null;
      class Racing extends DrizzleSupportKnowledgeRepository {
        override async recentDedupeCandidates(
          ...args: Parameters<DrizzleSupportKnowledgeRepository['recentDedupeCandidates']>
        ) {
          const rows = await super.recentDedupeCandidates(...args);
          if (action === 'approve') {
            const approved = await knowledge.approveCandidate(tenantA, owner, candidate.id, {
              idempotencyKey: key('race-body-approve'),
              expectedVersion: candidate.version,
              edit: null,
            });
            approvedArticleId = approved.articleId;
          } else {
            await ctx.container.database.db.execute(
              sql`UPDATE support_learning_candidates SET created_at = now() - interval '31 days'
                  WHERE id = ${candidate.id}`,
            );
            expect(await learning.purge(tenantA, ctx.container.clock.now())).toBe(1);
          }
          return rows;
        }
      }
      next = { ...next, output: { ...lesson, title: 'تنظیمات دستگاه مشتری' } } as SupportAiOutcome;
      const other = await conversationWithReply(scopeA, BOT, support, '7000097', 'راهنمای اتصال.');
      await handBack(scopeA, support, other.conversationId);
      const now = ctx.container.clock.now();
      expect(
        await makeLearning(new Racing(ctx.container.database.db)).runDue(scopeA, {
          now,
          leaseUntil: new Date(now.getTime() + 60_000),
          limit: 5,
        }),
      ).toEqual({ learning_candidate_created: 1 });
      const all = await knowledge.listCandidates(tenantA, owner, {});
      expect(all).toHaveLength(2);
      expect(all.find((entry) => entry.id === candidate.id)).toMatchObject({ sourceCount: 1 });
      expect(all.find((entry) => entry.id !== candidate.id)).toMatchObject({
        sourceCount: 1,
        replacesArticleId: null,
        relatedArticleId: approvedArticleId,
      });
    },
  );

  it('suggests a review from distinct current staff replies without changing the published article', async () => {
    const c = ctx.container;
    const step = 'در تنظیمات برنامه پروتکل TCP را انتخاب کنید.';
    const body = `تنظیمات اتصال را برای خطای NXDOMAIN در این برنامه بررسی کنید.\n۱. ${step}`;
    const conflicting = body.replace('TCP', 'UDP');
    const importSetting = 'support.knowledge.steps_import_enabled';
    const importEnabled = await c.settingsService.get(tenantA, owner, importSetting);
    await c.settingsService.set(tenantA, owner, {
      key: importSetting,
      value: true,
      expectedVersion: importEnabled.version,
      idempotencyKey: key('steps'),
    });
    await c.supportKnowledge.importDrafts(tenantA, owner, {
      document: {
        version: 1,
        articles: [
          {
            externalId: 'stale-review-fixture',
            content: { title: 'راهنمای بررسی اتصال', body, category: 'CONNECTION', tags: [] },
            metadata: {
              automation: 'AUTOMATIC',
              errorSignatures: ['NXDOMAIN'],
              steps: [{ no: 1, text: step }],
            },
          },
        ],
      },
      rows: [0],
      idempotencyKey: key('suggest-article'),
    });
    const [draft] = await c.supportKnowledge.listArticles(tenantA, owner, { state: 'DRAFT' });
    const published = await c.supportKnowledge.publishArticle(tenantA, owner, draft!.id, {
      expectedVersion: draft!.version,
      idempotencyKey: key('publish-steps'),
    });
    const created = published.enabled
      ? published
      : await c.supportKnowledge.setEnabled(tenantA, owner, published.id, {
          expectedVersion: published.version,
          idempotencyKey: key('enable-steps'),
          enabled: true,
        });
    const first = await conversationWithReply(scopeA, BOT, support, '7000001', conflicting);
    await handBack(scopeA, support, first.conversationId);
    const db = c.database.db;
    async function read(q?: string) {
      return (await c.supportKnowledge.listArticles(tenantA, owner, { q })).find(
        (entry) => entry.id === created.id,
      );
    }
    expect((await read())?.reviewSuggestion).toBeUndefined();
    expect(articleView((await read())!).reviewDue).toBe(false);
    // Replayed work on the same Telegram source does not add a vote.
    await db.execute(sql`
      INSERT INTO support_learning_jobs
        (id, tenant_id, conversation_id, source_outbound_id, trigger, idempotency_key, state, outcome)
      SELECT ${c.ids.uuid()}, tenant_id, conversation_id, source_outbound_id, 'HANDBACK',
             ${key('same-advice')}, 'DONE', 'declined'
      FROM support_learning_jobs WHERE source_outbound_id = ${first.outboundId}
    `);
    for (const [index, reply] of [
      conflicting,
      body,
      `${conflicting} password is synthetic-test-value987`,
      conflicting,
    ].entries()) {
      const staff = await conversationWithReply(
        scopeA,
        BOT,
        support,
        String(7000081 + index),
        reply,
      );
      await handBack(scopeA, support, staff.conversationId);
      if (index < 3) expect((await read())?.reviewSuggestion).toBeUndefined();
    }
    expect(requests).toEqual([]);
    expect(await c.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
    expect((await read('راهنمای بررسی اتصال'))?.reviewSuggestion).toEqual(
      (await read())?.reviewSuggestion,
    );
    expect(await c.supportKnowledge.listArticles(tenantB, ownerB, {})).toEqual([]);
    expect(await read()).toMatchObject({
      state: 'APPROVED',
      enabled: true,
      revision: created.revision,
      version: created.version,
      reviewSuggestion: { count: 3, at: expect.any(Date) },
    });
    expect(articleView((await read())!).reviewDue).toBe(true);
    const reports: Parameters<typeof c.businessConversations.recordMessage>[2][] = [];
    for (const [index, revision] of [
      created.revision,
      created.revision,
      created.revision,
      created.revision + 1,
    ].entries()) {
      const chat = String(7000121 + index);
      await db.execute(sql`
        INSERT INTO customers (id, tenant_id, telegram_user_id, status)
        VALUES (${c.ids.uuid()}, ${SEED_IDS.tenantA}, ${chat}, 'ACTIVE')
      `);
      const thread = await conversationWithReply(scopeA, BOT, support, chat, step);
      const sentAt = c.clock.now();
      const report = {
        idempotencyKey: key('failure-reply'),
        botInstanceId: BOT,
        edited: false,
        message: {
          connectionId: `conn-${BOT}`,
          chatId: chat,
          chatType: 'private' as const,
          messageId: 901,
          fromUserId: chat,
          senderBusinessBotId: null,
          isFromOffline: false,
          sentAt,
          editedAt: null,
          kind: 'TEXT' as const,
          text: 'درست نشد',
          photo: null,
        },
      };
      reports.push(report);
      await c.businessConversations.recordMessage(scopeA, system(), report);
      const at = new Date(sentAt.getTime() - 1).toISOString();
      const inserted = await db.execute(sql`
        INSERT INTO support_troubleshooting_episodes (
          id, tenant_id, customer_id, conversation_id, control_epoch, evidence, failed_step_source, opened_at, last_activity_at
        )
        SELECT ${c.ids.uuid()}, b.tenant_id, b.customer_id, b.id, b.control_epoch,
          jsonb_build_object(
            'customerTurn', jsonb_build_object('messageId', m.id, 'businessVersion', m.content_version),
            'steps', jsonb_build_array(jsonb_build_object(
              'articleId', ${created.id}::uuid, 'revision', ${revision}::int,
              'number', 1, 'author', 'STAFF', 'result', 'FAILED', 'recordedAt', ${at}::text
            ))
          ),
          jsonb_build_object('messageId', m.id, 'businessVersion', m.content_version,
            'articleId', ${created.id}::uuid, 'revision', ${revision}::int,
            'number', 1, 'recordedAt', ${at}::text
          ),
          m.sent_at, clock_timestamp()
        FROM business_conversations b JOIN business_messages m
          ON m.tenant_id = b.tenant_id AND m.conversation_id = b.id
        WHERE b.id = ${thread.conversationId} AND m.telegram_message_id = 901
        RETURNING id
      `);
      expect(inserted.rows).toHaveLength(1);
      expect((await read())?.failedStepReviewSuggestion?.count).toBe(index < 2 ? undefined : 3);
    }
    const originalFailure = reports[0]!;
    await c.businessConversations.recordMessage(scopeA, system(), {
      ...originalFailure,
      idempotencyKey: key('edited-failure-reply'),
      edited: true,
      message: {
        ...originalFailure.message,
        text: 'وصل شد',
        editedAt: new Date(originalFailure.message.sentAt.getTime() + 1000),
      },
    });
    expect((await read())?.failedStepReviewSuggestion).toBeUndefined();
    const unrelated = await c.businessConversations.recordMessage(scopeA, system(), {
      ...originalFailure,
      idempotencyKey: key('unrelated-failure-reply'),
      message: { ...originalFailure.message, messageId: 902, sentAt: c.clock.now(), text: 'نشد' },
    });
    expect(unrelated).not.toBeNull();
    // The episode's ordinary latest turn advances. The old failed result must
    // remain tied to the edited original rather than the new ambiguous reply.
    await db.execute(sql`
      UPDATE support_troubleshooting_episodes e
      SET evidence = jsonb_set(e.evidence, '{customerTurn}', jsonb_build_object(
        'messageId', m.id, 'businessVersion', m.content_version
      ))
      FROM business_messages m
      WHERE m.tenant_id = e.tenant_id AND m.conversation_id = e.conversation_id
        AND m.telegram_message_id = 902 AND e.conversation_id = ${unrelated!.conversationId}
    `);
    expect((await read())?.failedStepReviewSuggestion).toBeUndefined();

    expect((await read())?.reviewSuggestion?.count).toBe(3);
    expect(requests).toEqual([]);

    const settingKey = 'support.knowledge.review_signal_threshold';
    const current = await c.settingsService.get(tenantA, owner, settingKey);
    await c.settingsService.set(tenantA, owner, {
      key: settingKey,
      value: 4,
      expectedVersion: current.version,
      idempotencyKey: key('threshold'),
    });
    expect((await read())?.reviewSuggestion).toBeUndefined();
    await c.settingsService.set(tenantA, owner, {
      key: settingKey,
      value: 3,
      expectedVersion: (await c.settingsService.get(tenantA, owner, settingKey)).version,
      idempotencyKey: key('restore-threshold'),
    });
    expect(articleView((await read())!).reviewDue).toBe(true);
    await c.supportKnowledge.confirmArticleReview(tenantA, owner, created.id, {
      expectedVersion: created.version,
      idempotencyKey: key('confirm-suggested-review'),
    });
    const checked = (await read())!;
    expect(articleView(checked).reviewDue).toBe(false);
    expect(checked.reviewSuggestion).toBeUndefined();
    expect(checked.failedStepReviewSuggestion).toBeUndefined();
    expect(checked).toMatchObject({ state: 'APPROVED', enabled: true, revision: created.revision });
  });

  it('the retention purges the title, body, rationale and tags of candidates never approved', async () => {
    const { candidate } = await pendingCandidate();
    const now = ctx.container.clock.now();
    // Not yet due: nothing is purged.
    expect(await learning.purge(tenantA, now)).toBe(0);
    await ctx.container.database.db.execute(
      sql`UPDATE support_learning_candidates SET created_at = now() - interval '31 days'`,
    );
    expect(await learning.purge(tenantA, now)).toBe(1);
    const [purged] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    // PR #203 review, finding 6: no learning text outlives the purge, the title and tags
    // included. Only the normalised title stays, as the duplicate check's match key.
    expect(purged).toMatchObject({
      id: candidate.id,
      title: null,
      body: null,
      rationale: null,
      tags: [],
    });
    const raw = await ctx.container.database.db.execute(
      sql`SELECT title, tags::text AS tags, normalized_title FROM support_learning_candidates`,
    );
    expect(raw.rows).toEqual([
      { title: null, tags: '{}', normalized_title: candidate.normalizedTitle },
    ]);
    expect(JSON.stringify(raw.rows)).not.toContain('v2rayNG');
    // A purged candidate cannot be approved as proposed: there is nothing to publish.
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: purged!.version,
        edit: null,
      }),
      'support_knowledge.not_in_state',
    );
  });

  it('a stopped tenant takes no review', async () => {
    const { candidate } = await pendingCandidate();
    await ctx.container.database.db.execute(
      sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}`,
    );
    await expectCode(
      ctx.container.supportKnowledge.approveCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version,
        edit: null,
      }),
      'support_knowledge.scope_stopped',
    );
  });
  it('a stopped tenant: no learning job claimed, no provider call, no write; retention does nothing', async () => {
    const { conversationId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000001',
      'سلام. لینک را از «سرویس‌های من» کپی کنید و در v2rayNG با + وارد کنید.',
    );
    await handBack(scopeA, support, conversationId);
    expect(await jobCount()).toBe(1);
    const stop = (status: 'STOPPED' | 'ACTIVE') =>
      ctx.container.database.db.execute(
        sql`UPDATE tenants SET status = ${status} WHERE id = ${tenantA.tenantId}`,
      );
    const jobs = async () =>
      (
        await ctx.container.database.db.execute(
          sql`SELECT state, outcome, attempts, claimed_until FROM support_learning_jobs`,
        )
      ).rows;
    await stop('STOPPED');
    try {
      await loop.tick();
      // Left exactly as it was: not leased, not counted, not resolved, no provider call.
      expect(requests).toEqual([]);
      expect(await jobs()).toEqual([
        { state: 'QUEUED', outcome: null, attempts: 0, claimed_until: null },
      ]);
      expect(await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {})).toEqual([]);
    } finally {
      await stop('ACTIVE');
    }
    // Claimed while active, the tenant stops before the provider call: nothing happens.
    const now = ctx.container.clock.now();
    const [claimed] = await repo.claimDue(tenantA, now, new Date(now.getTime() + 60_000), 1);
    await stop('STOPPED');
    try {
      expect(await learning.produce(tenantA, claimed!)).toBe('inactive');
      expect(requests).toEqual([]);
      expect(await jobs()).toMatchObject([{ state: 'QUEUED', outcome: null, attempts: 1 }]);
    } finally {
      await stop('ACTIVE');
    }
  });

  it('a stopped tenant: the retention is a pass that purges nothing', async () => {
    const { candidate } = await pendingCandidate();
    await ctx.container.database.db.execute(
      sql`UPDATE support_learning_candidates SET created_at = now() - interval '31 days'`,
    );
    const now = ctx.container.clock.now();
    await ctx.container.database.db.execute(
      sql`UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}`,
    );
    try {
      expect(await learning.purge(tenantA, now)).toBe(0);
    } finally {
      await ctx.container.database.db.execute(
        sql`UPDATE tenants SET status = 'ACTIVE' WHERE id = ${tenantA.tenantId}`,
      );
    }
    const [kept] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(kept).toMatchObject({ id: candidate.id, body: lesson.body });
    expect(await learning.purge(tenantA, now)).toBe(1);
  });
  // --- Substitute review of PR #203 ------------------------------------------------------

  /** A barrier: `arrive` resolves `all` once `n` callers arrived, or after `ms` regardless. */
  function barrier(n: number, ms: number) {
    let arrived = 0;
    let open!: () => void;
    const all = new Promise<void>((resolve) => {
      open = resolve;
    });
    return {
      arrive: async () => {
        arrived += 1;
        if (arrived >= n) open();
        await Promise.race([all, new Promise((resolve) => setTimeout(resolve, ms))]);
      },
    };
  }

  /** A second reply, DELIVERED, in the same conversation. */
  async function anotherReply(conversationId: string, operator: ActorContext, text: string) {
    const row = await ctx.container.businessConversations.send(scopeA, operator, {
      conversationId,
      idempotencyKey: key('send'),
      text,
    });
    await ctx.container.database.db.execute(
      sql`UPDATE business_outbound_messages SET state = 'DELIVERED', resolved_at = now(), telegram_message_id = 902 WHERE id = ${row.id}`,
    );
    return row.id;
  }

  async function articleRows() {
    return (
      await ctx.container.database.db.execute(
        sql`SELECT source, state, title, body, revision FROM support_knowledge_articles ORDER BY created_at`,
      )
    ).rows;
  }

  it('finding 2: a LEARNED article edited or a draft published with personal data is refused; MANUAL too', async () => {
    const k = ctx.container.supportKnowledge;
    const { candidate } = await pendingCandidate();
    await k.approveCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('approve'),
      expectedVersion: candidate.version,
      edit: null,
    });
    const [learned] = await k.listArticles(tenantA, owner, {});
    expect(learned).toMatchObject({ source: 'LEARNED', revision: 1 });
    // An approved LEARNED article is republished by an edit: scrubbed like the approval was.
    await expectCode(
      k.updateArticle(tenantA, owner, learned!.id, {
        idempotencyKey: key('u'),
        expectedVersion: learned!.version,
        content: { ...asContent(learned!), body: 'به de1.example.com:443 وصل شوید' },
      }),
      'support_knowledge.sensitive_content',
    );
    expect(await k.revisions(tenantA, owner, learned!.id)).toHaveLength(1);
    // A MANUAL article is repeated to every customer just the same (OQ-TB-54, fail closed).
    await expectCode(
      k.createArticle(tenantA, owner, {
        idempotencyKey: key('c'),
        content: {
          title: 'پشتیبانی',
          body: 'به t.me/ali_reza پیام بدهید',
          category: 'GENERAL',
          tags: [],
        },
        publish: true,
      }),
      'support_knowledge.sensitive_content',
    );
    // A draft written before a scrubber rule (or around it) is scrubbed as it is published.
    const draft = await k.createArticle(tenantA, owner, {
      idempotencyKey: key('c'),
      content: { title: 'پرداخت', body: 'پرداخت از منوی کیف پول.', category: 'PAYMENTS', tags: [] },
      publish: false,
    });
    await ctx.container.database.db.execute(
      sql`UPDATE support_knowledge_articles SET body = 'به کارت 6037  9975  1234  5678 واریز کنید' WHERE id = ${draft.id}`,
    );
    await expectCode(
      k.publishArticle(tenantA, owner, draft.id, {
        idempotencyKey: key('p'),
        expectedVersion: draft.version,
      }),
      'support_knowledge.sensitive_content',
    );
    expect(await articleRows()).toMatchObject([
      { source: 'LEARNED', state: 'APPROVED', revision: 1, body: lesson.body },
      { source: 'MANUAL', state: 'DRAFT', revision: 0 },
    ]);
    expect((await knowledgeInContext(tenantA as never)).map((e) => e.answer)).toEqual([
      lesson.body,
    ]);
  });

  it('finding 3: two proposals racing on one conversation enqueue exactly one job', async () => {
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000010',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    const second = await anotherReply(conversationId, support, 'و حالت هواپیما را خاموش کنید.');
    // Both transactions stop at their first count until the other arrives (or 750 ms pass):
    // without the enqueue lock both count zero; with it the second is still waiting for the
    // lock, so the first goes on alone and the second counts the first one's job.
    const gate = barrier(2, 750);
    class Racing extends DrizzleSupportKnowledgeRepository {
      override async countJobsSince(
        ...args: Parameters<DrizzleSupportKnowledgeRepository['countJobsSince']>
      ) {
        await gate.arrive();
        return super.countJobsSince(...args);
      }
    }
    const racing = makeLearning(new Racing(ctx.container.database.db));
    const results = await Promise.allSettled([
      racing.propose(tenantA, support, conversationId, { idempotencyKey: key('p'), outboundId }),
      racing.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        outboundId: second,
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(isNexaError(refused.reason) ? refused.reason.code : refused.reason).toBe(
      'support_knowledge.learning_rate_limited',
    );
    expect(await jobCount()).toBe(1);
  });

  it('finding 3: thirty jobs in the hour refuse the next proposal (RATE_LIMITED, TENANT)', async () => {
    const seeded = await conversationWithReply(scopeA, BOT, support, '7000011', 'پاسخ اول.');
    for (let i = 0; i < 30; i += 1) {
      await ctx.container.database.db.execute(
        sql`INSERT INTO support_learning_jobs (id, tenant_id, conversation_id, source_outbound_id, trigger, idempotency_key, created_at, updated_at)
            VALUES (gen_random_uuid(), ${tenantA.tenantId}, ${seeded.conversationId}, ${seeded.outboundId}, 'HANDBACK', ${`seed-${String(i)}`}, now() - interval '10 minutes', now())`,
      );
    }
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000012',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    try {
      await learning.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        outboundId,
      });
      throw new Error('expected RATE_LIMITED');
    } catch (error) {
      expect(isNexaError(error) ? [error.code, error.details['window']] : error).toEqual([
        'support_knowledge.learning_rate_limited',
        'TENANT',
      ]);
    }
    expect(await jobCount()).toBe(30);
  });

  async function racedDecision(first: 'approve' | 'reject') {
    const { candidate } = await pendingCandidate();
    // Each decision stops after its transaction READ the candidate PENDING at its version, and
    // before its conditional UPDATE: the service's own checks have passed for both.
    const waiting = new Map<string, () => void>();
    const reached = new Map<string, Promise<void>>();
    const arrive = (name: string) => {
      let signal!: () => void;
      reached.set(name, new Promise<void>((resolve) => (signal = resolve)));
      return { signal: () => signal() };
    };
    const arrivals = { approve: arrive('approve'), reject: arrive('reject') };
    const hold = (name: 'approve' | 'reject') =>
      new Promise<void>((resolve) => {
        waiting.set(name, resolve);
        arrivals[name].signal();
      });
    class Held extends DrizzleSupportKnowledgeRepository {
      override async approveCandidate(
        ...args: Parameters<DrizzleSupportKnowledgeRepository['approveCandidate']>
      ) {
        await hold('approve');
        return super.approveCandidate(...args);
      }
      override async rejectCandidate(
        ...args: Parameters<DrizzleSupportKnowledgeRepository['rejectCandidate']>
      ) {
        await hold('reject');
        return super.rejectCandidate(...args);
      }
    }
    const c = ctx.container;
    const service = new SupportKnowledgeService({
      repository: new Held(c.database.db),
      settings: c.settingsResolver,
      guard: c.guard,
      uow: c.uow,
      audit: c.audit,
      opsLog: c.opsLogWriter,
      sessions: c.sessions,
      idempotency: c.idempotency,
      scopeActivity: c.tenants,
      clock: c.clock,
      ids: c.ids,
    });
    const decisions = {
      approve: service.approveCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('approve'),
        expectedVersion: candidate.version,
        edit: null,
      }),
      reject: service.rejectCandidate(tenantA, owner, candidate.id, {
        idempotencyKey: key('reject'),
        expectedVersion: candidate.version,
      }),
    };
    await Promise.all([reached.get('approve'), reached.get('reject')]);
    const second = first === 'approve' ? 'reject' : 'approve';
    waiting.get(first)!();
    const winner = await decisions[first];
    waiting.get(second)!();
    const loser = await decisions[second].then(
      () => 'committed',
      (error: unknown) => (isNexaError(error) ? error.code : String(error)),
    );
    return { winner, loser };
  }

  it('finding 4: approve and reject racing on one candidate — the approval wins, nothing else moves', async () => {
    const { winner, loser } = await racedDecision('approve');
    expect(winner.state).toBe('APPROVED');
    expect(loser).toBe('support_knowledge.not_in_state');
    const [row] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(row).toMatchObject({
      state: 'APPROVED',
      rejectReason: null,
      articleId: winner.articleId,
    });
    expect(await articleRows()).toHaveLength(1);
  });

  it('finding 4: approve and reject racing on one candidate — the rejection wins, no article', async () => {
    const { winner, loser } = await racedDecision('reject');
    expect(winner.state).toBe('REJECTED');
    expect(loser).toBe('support_knowledge.not_in_state');
    const [row] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(row).toMatchObject({ state: 'REJECTED', rejectReason: 'REVIEWER', articleId: null });
    expect(await articleRows()).toHaveLength(0);
  });

  it('finding 4: each conditional UPDATE names both its from-state and the version read', async () => {
    const { candidate } = await pendingCandidate();
    const now = ctx.container.clock.now();
    const decide = { reviewerAdminId: owner.id!, now };
    // A PENDING candidate at another version: neither UPDATE touches it.
    expect(
      await repo.approveCandidate(
        tenantA,
        candidate.id,
        { ...decide, expectedVersion: candidate.version + 1, articleId: candidate.id },
        undefined,
      ),
    ).toBeNull();
    expect(
      await repo.rejectCandidate(
        tenantA,
        candidate.id,
        { ...decide, expectedVersion: candidate.version + 1 },
        undefined,
      ),
    ).toBeNull();
    // A candidate the scrubber REJECTED at the version named: neither UPDATE touches it.
    await ctx.container.database.db.execute(
      sql`UPDATE support_learning_candidates SET state = 'REJECTED', reject_reason = 'SENSITIVE_CONTENT', sensitive_kinds = ARRAY['PHONE'], reviewed_at = now() WHERE id = ${candidate.id}`,
    );
    expect(
      await repo.approveCandidate(
        tenantA,
        candidate.id,
        { ...decide, expectedVersion: candidate.version, articleId: candidate.id },
        undefined,
      ),
    ).toBeNull();
    expect(
      await repo.rejectCandidate(
        tenantA,
        candidate.id,
        { ...decide, expectedVersion: candidate.version },
        undefined,
      ),
    ).toBeNull();
    const [row] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(row).toMatchObject({
      state: 'REJECTED',
      rejectReason: 'SENSITIVE_CONTENT',
      version: candidate.version,
    });
  });

  it('finding 5: a proposal key is bound to its reply — reused for another is a payload mismatch', async () => {
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000013',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    // Another reply in the SAME conversation, so only the reply tells the two payloads apart.
    const otherReply = await anotherReply(conversationId, support, 'پاسخ دیگر.');
    const shared = key('p');
    const first = await learning.propose(tenantA, support, conversationId, {
      idempotencyKey: shared,
      outboundId,
    });
    // The same key and payload: a replay, the same job.
    expect(
      (
        await learning.propose(tenantA, support, conversationId, {
          idempotencyKey: shared,
          outboundId,
        })
      ).id,
    ).toBe(first.id);
    await expectCode(
      learning.propose(tenantA, support, conversationId, {
        idempotencyKey: shared,
        outboundId: otherReply,
      }),
      'platform.idempotency_payload_mismatch',
    );
    expect(await jobCount()).toBe(1);
  });

  it('finding 7: a lesson the scrubber rejected never absorbs the same lesson proposed cleanly', async () => {
    next = {
      ...next,
      output: { ...lesson, body: `${lesson.body} یا به @pay_admin1 پیام بدهید.` },
    } as SupportAiOutcome;
    await pendingCandidate();
    let all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toMatchObject([{ state: 'REJECTED', rejectReason: 'SENSITIVE_CONTENT' }]);
    // The same lesson (same title), clean, from another conversation: its own PENDING candidate.
    next = { ...next, output: lesson } as SupportAiOutcome;
    const other = await conversationWithReply(scopeA, BOT, support, '7000015', 'همان پاسخ.');
    await handBack(scopeA, support, other.conversationId);
    await loop.tick();
    all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all.map((row) => [row.state, row.rejectReason, row.sourceCount]).sort()).toEqual([
      ['PENDING', null, 1],
      ['REJECTED', 'SENSITIVE_CONTENT', 1],
    ]);
    const pending = all.find((row) => row.state === 'PENDING')!;
    expect(pending.body).toBe(lesson.body);
    // Phase 4 PR-2: a reviewer's rejection no longer absorbs it either — the same lesson proposed
    // after a rejection is a new PENDING candidate (dedupe only against PENDING).
    await ctx.container.supportKnowledge.rejectCandidate(tenantA, owner, pending.id, {
      idempotencyKey: key('reject'),
      expectedVersion: pending.version,
    });
    const third = await conversationWithReply(scopeA, BOT, support, '7000016', 'باز همان پاسخ.');
    await handBack(scopeA, support, third.conversationId);
    await loop.tick();
    all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all).toHaveLength(3);
    expect(all.find((row) => row.id === pending.id)).toMatchObject({ sourceCount: 1 });
  });

  it('nit: the reviewer’s reject note is scrubbed before it reaches the audit log', async () => {
    const { candidate } = await pendingCandidate();
    await ctx.container.supportKnowledge.rejectCandidate(tenantA, owner, candidate.id, {
      idempotencyKey: key('reject'),
      expectedVersion: candidate.version,
      note: 'مشتری با ۰۹۱۲۱۲۳۴۵۶۷ تماس گرفت؛ موردی است',
    });
    const audits = await ctx.container.database.db.execute(
      sql`SELECT after::text AS after FROM audit_logs WHERE action = 'support_knowledge.candidate.reject' AND result = 'SUCCESS'`,
    );
    expect(audits.rows).toHaveLength(1);
    const after = (audits.rows[0] as { after: string }).after;
    expect(after).not.toMatch(/0912|۰۹۱۲|1234567|۱۲۳۴۵۶۷/u);
    expect(after).toContain('[REDACTED:PHONE]');
  });

  it('keeps a tenant stopped after learning preparation from reaching egress', async () => {
    const { conversationId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000017',
      'برای وارد کردن اشتراک از دکمهٔ افزودن برنامه استفاده کنید.',
    );
    await handBack(scopeA, support, conversationId);
    beforeProvider = async () => {
      await ctx.container.database.db.execute(sql`
        UPDATE tenants SET status = 'STOPPED' WHERE id = ${tenantA.tenantId}
      `);
    };
    await loop.tick();
    expect(requests).toEqual([]);
    const current = await ctx.container.database.db.execute(sql`
      SELECT state, outcome, candidate_id FROM support_learning_jobs
    `);
    expect(current.rows).toEqual([{ state: 'QUEUED', outcome: null, candidate_id: null }]);
  });

  it('nit: a tenant stopped during the provider call writes nothing; the job stays QUEUED', async () => {
    const { conversationId } = await conversationWithReply(
      scopeA,
      BOT,
      support,
      '7000017',
      'سلام. لینک را از «سرویس‌های من» کپی کنید و در v2rayNG با + وارد کنید.',
    );
    await handBack(scopeA, support, conversationId);
    const status = (value: 'STOPPED' | 'ACTIVE') =>
      ctx.container.database.db.execute(
        sql`UPDATE tenants SET status = ${value} WHERE id = ${tenantA.tenantId}`,
      );
    onGenerate = () => status('STOPPED').then(() => undefined);
    try {
      await loop.tick();
      expect(requests).toHaveLength(1);
      const jobs = await ctx.container.database.db.execute(
        sql`SELECT state, outcome, candidate_id FROM support_learning_jobs`,
      );
      expect(jobs.rows).toEqual([{ state: 'QUEUED', outcome: null, candidate_id: null }]);
      const candidates = await ctx.container.database.db.execute(
        sql`SELECT count(*)::int AS n FROM support_learning_candidates`,
      );
      expect((candidates.rows[0] as { n: number }).n).toBe(0);
    } finally {
      onGenerate = null;
      await status('ACTIVE');
    }
  });

  /** D8: a conversation where the customer asked and the OWNER answered from the phone. */
  async function conversationWithOwnerTyping(chat: string, typed: string) {
    const c = ctx.container;
    const { conversationId } = await conversationWithReply(scopeA, BOT, support, chat, 'x');
    const record = (messageId: number, from: string, text: string) =>
      c.businessConversations.recordMessage(scopeA, system(), {
        idempotencyKey: key('msg'),
        botInstanceId: BOT,
        edited: false,
        message: {
          connectionId: `conn-${BOT}`,
          chatId: chat,
          chatType: 'private',
          messageId,
          fromUserId: from,
          senderBusinessBotId: null,
          isFromOffline: false,
          sentAt: new Date(),
          editedAt: null,
          kind: 'TEXT',
          text,
          photo: null,
        },
      });
    await record(31, chat, 'هنوز وصل نمی‌شود');
    await record(32, '5000001', typed); // the business owner, typing in the Telegram app
    const rows = await c.database.db.execute(
      sql`SELECT id, origin FROM business_messages
          WHERE conversation_id = ${conversationId} AND telegram_message_id IN (31, 32)
          ORDER BY telegram_message_id`,
    );
    const [customer, human] = rows.rows as { id: string; origin: string }[];
    expect(customer?.origin).toBe('INBOUND');
    expect(human?.origin).toBe('HUMAN');
    return { conversationId, customerMessageId: customer!.id, ownerMessageId: human!.id };
  }

  it('does not retain a proposal from owner text edited during a provider request', async () => {
    const chat = '7000031';
    const { conversationId, ownerMessageId } = await conversationWithOwnerTyping(
      chat,
      'برای وصل شدن برنامه را دوباره باز کنید.',
    );
    await learning.propose(tenantA, owner, conversationId, {
      idempotencyKey: key('p'),
      messageId: ownerMessageId,
    });
    onGenerate = async () => {
      const editedAt = new Date(Date.now() + 1_000);
      await ctx.container.businessConversations.recordMessage(scopeA, system(), {
        idempotencyKey: key('edit'),
        botInstanceId: BOT,
        edited: true,
        message: {
          connectionId: `conn-${BOT}`,
          chatId: chat,
          chatType: 'private',
          messageId: 32,
          fromUserId: '5000001',
          senderBusinessBotId: null,
          isFromOffline: false,
          sentAt: new Date(),
          editedAt,
          kind: 'TEXT',
          text: 'لطفاً وضعیت اتصال را دوباره بررسی کنید.',
          photo: null,
        },
      });
      const source = await ctx.container.database.db.execute(sql`
        SELECT text FROM business_messages WHERE id = ${ownerMessageId}
      `);
      expect(source.rows).toEqual([{ text: 'لطفاً وضعیت اتصال را دوباره بررسی کنید.' }]);
    };
    await loop.tick();
    expect(requests).toHaveLength(1);
    const saved = await ctx.container.database.db.execute(
      sql`SELECT candidate_id FROM support_learning_jobs`,
    );
    expect(saved.rows).toEqual([{ candidate_id: null }]);
  });

  it('D8: a reply the owner typed on the phone can be proposed, scrubbed and reviewed', async () => {
    const { conversationId, ownerMessageId } = await conversationWithOwnerTyping(
      '7000031',
      'سلام. برنامه را ببندید و دوباره باز کنید؛ اگر نشد با ۰۹۱۲۱۲۳۴۵۶۷ تماس بگیرید.',
    );
    const job = await learning.propose(tenantA, owner, conversationId, {
      idempotencyKey: key('p'),
      messageId: ownerMessageId,
    });
    expect(job).toMatchObject({
      sourceMessageId: ownerMessageId,
      sourceOutboundId: null,
      trigger: 'OPERATOR_PROPOSAL',
      idempotencyKey: `learning:message:${ownerMessageId}`,
    });
    await loop.tick();
    // The same scrub as any reply: the provider never reads the phone in what the owner typed.
    expect(requests).toHaveLength(1);
    const text = JSON.stringify(requests[0]);
    expect(text).not.toMatch(/0912|۰۹۱۲|1234567|۱۲۳۴۵۶۷/u);
    expect(text).toContain('برنامه را ببندید');
    // A candidate for a reviewer, never knowledge by itself.
    const [candidate] = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(candidate).toMatchObject({ state: 'PENDING', sourceCount: 1 });
    expect(await knowledgeInContext(tenantA as never)).toEqual([]);
    const stored = await ctx.container.database.db.execute(
      sql`SELECT source_message_id, source_outbound_id, source_refs FROM support_learning_candidates`,
    );
    expect(stored.rows[0]).toMatchObject({
      source_message_id: ownerMessageId,
      source_outbound_id: null,
    });
    // Audited like any proposal, naming the message.
    const audit = await ctx.container.database.db.execute(
      sql`SELECT after::text AS after FROM audit_logs
          WHERE action = 'support_knowledge.propose' AND result = 'SUCCESS'`,
    );
    expect((audit.rows[0] as { after: string }).after).toContain(ownerMessageId);
  });

  it('D8: a customer message is never a source, and an owner message needs the review permission', async () => {
    const { conversationId, customerMessageId, ownerMessageId } = await conversationWithOwnerTyping(
      '7000032',
      'برنامه را دوباره نصب کنید.',
    );
    // The customer's own words: refused, whoever asks.
    await expectCode(
      learning.propose(tenantA, owner, conversationId, {
        idempotencyKey: key('p'),
        messageId: customerMessageId,
      }),
      'support_knowledge.source_not_eligible',
    );
    // Another conversation's message id is not this conversation's.
    const other = await conversationWithOwnerTyping('7000033', 'پاسخ دیگر.');
    await expectCode(
      learning.propose(tenantA, owner, conversationId, {
        idempotencyKey: key('p'),
        messageId: other.ownerMessageId,
      }),
      'support_knowledge.source_not_eligible',
    );
    // No administrator wrote what the owner typed: proposing it is a reviewer's act.
    await expectCode(
      learning.propose(tenantA, support, conversationId, {
        idempotencyKey: key('p'),
        messageId: ownerMessageId,
      }),
      'platform.permission_denied',
    );
    // Both ids at once, or neither, is not a proposal.
    await expect(
      learning.propose(tenantA, owner, conversationId, {
        idempotencyKey: key('p'),
        messageId: ownerMessageId,
        outboundId: ownerMessageId,
      }),
    ).rejects.toThrow();
    expect(await jobCount()).toBe(0);
  });

  it('nit: an operator proposes only their own reply; another person’s needs the review permission', async () => {
    // The owner wrote this reply; support may not propose it.
    const { conversationId, outboundId } = await conversationWithReply(
      scopeA,
      BOT,
      owner,
      '7000018',
      'برای اتصال برنامه را دوباره باز کنید.',
    );
    await expectCode(
      learning.propose(tenantA, support, conversationId, { idempotencyKey: key('p'), outboundId }),
      'platform.permission_denied',
    );
    expect(await jobCount()).toBe(0);
    const denied = await ctx.container.database.db.execute(
      sql`SELECT after::text AS after FROM audit_logs WHERE action = 'support_knowledge.propose' AND result = 'DENIED'`,
    );
    expect(denied.rows).toHaveLength(1);
    expect((denied.rows[0] as { after: string }).after).toContain('support_knowledge.review');
    // Support wrote this one; the owner, a reviewer, may propose it.
    const theirs = await conversationWithReply(scopeA, BOT, support, '7000019', 'پاسخ پشتیبان.');
    await learning.propose(tenantA, owner, theirs.conversationId, {
      idempotencyKey: key('p'),
      outboundId: theirs.outboundId,
    });
    expect(await jobCount()).toBe(1);
  });
  it('review of PR #367: a candidate decided between the duplicate read and the merge is not merged into', async () => {
    const { candidate } = await pendingCandidate();
    // The reviewer rejects it AFTER the learning pass read the candidates, BEFORE it merges.
    class Racing extends DrizzleSupportKnowledgeRepository {
      override async recentDedupeCandidates(
        ...args: Parameters<DrizzleSupportKnowledgeRepository['recentDedupeCandidates']>
      ) {
        const rows = await super.recentDedupeCandidates(...args);
        await ctx.container.supportKnowledge.rejectCandidate(tenantA, owner, candidate.id, {
          idempotencyKey: key('race-reject'),
          expectedVersion: candidate.version,
        });
        return rows;
      }
    }
    const racing = makeLearning(new Racing(ctx.container.database.db));
    const other = await conversationWithReply(scopeA, BOT, support, '7000099', 'همان پاسخ.');
    await handBack(scopeA, support, other.conversationId);
    const counts = await racing.runDue(scopeA, {
      now: ctx.container.clock.now(),
      leaseUntil: new Date(ctx.container.clock.now().getTime() + 60_000),
      limit: 5,
    });
    expect(counts).toEqual({ learning_candidate_created: 1 });
    const all = await ctx.container.supportKnowledge.listCandidates(tenantA, owner, {});
    expect(all.map((row) => [row.state, row.sourceCount]).sort()).toEqual([
      ['PENDING', 1],
      ['REJECTED', 1],
    ]);
  });
});
