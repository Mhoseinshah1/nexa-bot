import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  API_PREFIX,
  AUTH_ROUTES,
  BUSINESS_CHAT_ROUTES,
  SESSION_COOKIE_NAME,
  SUPPORT_AI_CALLBACK_ACTIONS,
  SUPPORT_AI_HANDOFF_QUALITY_KEY,
  SUPPORT_ANALYTICS_ROUTES,
  TICKET_ROUTES,
  businessChatDetailResponseSchema,
  businessHandoffReasonOf,
  businessChatListResponseSchema,
  businessOutboundOriginOf,
  businessUnansweredSince,
  isNexaError,
  supportAnalyticsResponseSchema,
  supportAiCallbackData,
  supportAutoOutcomeCountsOf,
  supportHandoffCountsOf,
  systemJobActor,
  ticketDetailResponseSchema,
  type ActorContext,
  type BotInstanceId,
  type BusinessBotRight,
  type CorrelationId,
  type UserId,
} from '@nexa/contracts';
import { AudienceFixtures } from './audience-fixtures';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed } from '../../apps/api/src/infrastructure/persistence/seed';
import { withDatabaseScope } from '../../apps/api/src/infrastructure/persistence/database-scope';
import {
  DrizzleBusinessConversationRepository,
  DrizzleBusinessEscalationRepository,
  DrizzleBusinessMessageRepository,
  DrizzleBusinessOutboundRepository,
} from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository';
import { BusinessOutboundService } from '../../apps/api/src/modules/commerce/business-chats/application/business-outbound.service';
import type { ParsedBusinessMessage } from '../../apps/api/src/modules/commerce/business-chats/domain/telegram-business';
import { SAME_ISSUE_RETURN_RULE } from '../../apps/api/src/modules/commerce/tickets/application/same-issue-return';
import { DrizzleSupportAnalyticsReader } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-analytics.reader';
import { readBusinessCohort } from '../../apps/api/src/modules/control/support-ai/infrastructure/support-business-cohort';
import { SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY } from '../../apps/api/src/modules/control/support-ai/application/support-ai-chain';
import {
  createApiApp,
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContext,
  migrateOnce,
  resetDatabase,
  testConfig,
  tenantA,
  tenantB,
  type TestContext,
} from './harness';
import { frozenPreA4DetailOutbound } from '../support/frozen-business-chat-outbound';
import {
  frozenPreA3Analytics,
  frozenPreA3ChatDetail,
  frozenPreA3ChatList,
  frozenPreA3TicketEscalations,
} from '../support/frozen-pre-a3-schemas';

/**
 * TB10 against a real PostgreSQL: the support notifications produced by their real
 * producers and read through the real inbox; the inbox's handoffs-first keyset and the
 * customer's wait; the provider health panel; and the analytics counts over a half-open
 * window, tenant by tenant.
 */

const BOT = SEED_IDS.botA1;
const OWNER = '5000001';
const OUR_BOT = '9000001';
const scopeA = { ...tenantA, botInstanceId: BOT } as never;

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isNexaError(error)) return { kind: error.kind, code: error.code };
    throw error;
  }
  throw new Error('Expected a refusal.');
}

describe('TB10 — support polish against the database', () => {
  let ctx: TestContext;
  let owner: ActorContext;
  let support: ActorContext;
  let finance: ActorContext;
  let messageSeq = 100;
  let keySeq = 0;
  const key = (label: string) => `${label}-${Date.now()}-${(keySeq += 1)}`;
  const system = () => systemJobActor('tb10-test', 'tb10-correlation' as CorrelationId);

  const message = (
    chatId: string,
    overrides: Partial<ParsedBusinessMessage> = {},
  ): ParsedBusinessMessage => {
    messageSeq += 1;
    return {
      connectionId: 'conn-1',
      chatId,
      chatType: 'private',
      messageId: messageSeq,
      fromUserId: chatId,
      senderBusinessBotId: null,
      isFromOffline: false,
      sentAt: new Date(),
      editedAt: null,
      kind: 'TEXT',
      text: 'سلام، اینترنتم وصل نمی‌شود',
      photo: null,
      ...overrides,
    };
  };
  const record = (m: ParsedBusinessMessage) =>
    ctx.container.businessConversations.recordMessage(scopeA, system(), {
      idempotencyKey: key('update'),
      botInstanceId: BOT,
      message: m,
      edited: false,
    });
  /** A customer writes; the conversation it lands in. */
  const customerWrites = async (chatId: string, sentAt = new Date()) =>
    (await record(message(chatId, { sentAt })))!.conversationId;
  const handOff = (conversationId: string) =>
    ctx.container.uow.run(scopeA, (tx) =>
      ctx.container.businessConversations.handOff(
        scopeA,
        conversationId,
        'HANDOFF_TOPIC',
        new Date(),
        tx,
      ),
    );
  const inbox = (actor: ActorContext) =>
    ctx.container.notificationCenter.list(tenantA, actor, {
      limit: 50,
      unreadOnly: false,
      before: null,
    });
  const connect = (rights: BusinessBotRight[]) =>
    ctx.container.businessConnections.applyReport(scopeA, system(), {
      idempotencyKey: key('connect'),
      botInstanceId: BOT,
      report: {
        connectionId: 'conn-1',
        ownerTelegramUserId: OWNER,
        ownerUserChatId: OWNER,
        isEnabled: true,
        rights,
        connectedAt: new Date('2026-10-01T00:00:00Z'),
      },
    });

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
  });
  beforeEach(async () => {
    await ctx.reset();
    const c = ctx.container;
    await c.database.db.execute(
      sql`UPDATE bot_instances SET telegram_bot_id = ${OUR_BOT} WHERE id = ${BOT}`,
    );
    await connect(['can_reply']);
    owner = adminActorFor(await createAdmin(c, tenantA, { username: 'own', roleKeys: ['owner'] }));
    support = adminActorFor(
      await createAdmin(c, tenantA, { username: 'sup', roleKeys: ['support'] }),
    );
    finance = adminActorFor(
      await createAdmin(c, tenantA, { username: 'fin', roleKeys: ['finance'] }),
    );
  });

  // -------------------------------------------------------------------------------------
  // Notification center
  // -------------------------------------------------------------------------------------

  describe('the support notifications', () => {
    it('a handoff reaches support’s inbox, linked to the conversation, and a takeover resolves it', async () => {
      const conversationId = await customerWrites('7000001');
      expect(await handOff(conversationId)).toBe(true);

      const [item] = await inbox(support);
      expect(item).toMatchObject({
        code: 'support.handoff_required',
        category: 'SUPPORT',
        severity: 'WARN',
        resolvedAt: null,
        link: { target: 'BUSINESS_CHAT', id: conversationId },
      });
      // Finance reads payments, not conversations.
      expect(await inbox(finance)).toEqual([]);
      expect((await ctx.container.notificationCenter.summary(tenantA, support)).unread).toBe(1);

      await ctx.container.businessConversations.takeOver(scopeA, support, {
        conversationId,
        idempotencyKey: key('takeover'),
      });
      const [after] = await inbox(support);
      expect(after?.resolvedAt).not.toBeNull();
    });

    it('a second handoff of the same conversation is the same notification, recurring', async () => {
      const conversationId = await customerWrites('7000002');
      await handOff(conversationId);
      await ctx.container.businessConversations.takeOver(scopeA, support, {
        conversationId,
        idempotencyKey: key('takeover'),
      });
      await ctx.container.businessConversations.resume(scopeA, support, {
        conversationId,
        idempotencyKey: key('resume'),
      });
      await handOff(conversationId);
      const open = (await inbox(support)).filter((one) => one.resolvedAt === null);
      expect(open).toHaveLength(1);
      expect(open[0]?.link).toEqual({ target: 'BUSINESS_CHAT', id: conversationId });
    });

    it('a connection that lost the right to reply reaches support, linked to the inbox', async () => {
      await connect(['can_read_messages']);
      const items = await inbox(support);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        code: 'support.business_connection.unusable',
        category: 'SUPPORT',
        link: { target: 'BUSINESS_CHATS', id: null },
      });
      // The recovery closes it and is no notification of its own.
      await connect(['can_reply']);
      const closed = await inbox(support);
      expect(closed).toHaveLength(1);
      expect(closed[0]?.resolvedAt).not.toBeNull();
    });

    it('a rejected key and a silent chain reach support_ai.configure holders only', async () => {
      await ctx.container.opsLog.record(tenantA, {
        code: 'support.ai_provider.credential_rejected',
        severity: 'ERROR',
        message: 'An AI provider rejected its key.',
        dedupeKey: 'support.ai_provider.credential_rejected:OPENAI',
        context: { provider: 'OPENAI' },
      });
      await ctx.container.opsLog.record(tenantA, {
        code: 'support.ai_provider.unavailable',
        severity: 'WARN',
        message: 'No configured AI provider could answer.',
        dedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
      });
      const mine = await inbox(owner);
      expect(mine.map((one) => one.code).sort()).toEqual([
        'support.ai_provider.credential_rejected',
        'support.ai_provider.unavailable',
      ]);
      expect(mine.every((one) => one.category === 'SUPPORT_AI')).toBe(true);
      expect(mine.every((one) => one.link.target === 'SUPPORT_AI')).toBe(true);
      // Support answers customers; it cannot act on a key, so it is not told about one.
      expect(await inbox(support)).toEqual([]);
      expect(
        (
          await refusal(
            ctx.container.notificationCenter.markAll(tenantA, support, { category: 'SUPPORT_AI' }),
          )
        ).kind,
      ).toBe('PERMISSION_DENIED');
    });
  });

  // -------------------------------------------------------------------------------------
  // The inbox
  // -------------------------------------------------------------------------------------

  describe('the inbox', () => {
    const list = (input: Parameters<DrizzleBusinessConversationRepository['list']>[1]) =>
      new DrizzleBusinessConversationRepository(ctx.container.database.db).list(scopeA, input);

    it('lists conversations waiting for a person first, then newest, and pages without a gap or a repeat', async () => {
      const t0 = Date.now() - 60 * 60_000;
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        ids.push(await customerWrites(`70001${i}`, new Date(t0 + i * 60_000)));
      }
      // The two OLDEST are handed off: they still come first.
      await handOff(ids[0]!);
      await handOff(ids[1]!);

      const all = await list({ limit: 50 });
      expect(all.map((item) => item.conversation.id)).toEqual([
        ids[1],
        ids[0],
        ids[5],
        ids[4],
        ids[3],
        ids[2],
      ]);

      // Page by two through the three-key keyset.
      const seen: string[] = [];
      let before: { priority: 0 | 1; at: Date; id: string } | undefined;
      for (let page = 0; page < 5; page += 1) {
        const rows = await list({ limit: 2, ...(before === undefined ? {} : { before }) });
        if (rows.length === 0) break;
        seen.push(...rows.map((row) => row.conversation.id));
        const last = rows[rows.length - 1]!;
        before = {
          priority: last.conversation.state === 'HANDOFF_REQUIRED' ? 1 : 0,
          at: last.activityAt,
          id: last.conversation.id,
        };
      }
      expect(seen).toEqual(all.map((item) => item.conversation.id));

      // The state filter still works, and only the handed-off ones are HANDOFF_REQUIRED.
      const handoffs = await list({ state: 'HANDOFF_REQUIRED', limit: 50 });
      expect(handoffs.map((item) => item.conversation.id)).toEqual([ids[1], ids[0]]);
      const ai = await list({ state: 'AI_ACTIVE', limit: 50 });
      expect(ai).toHaveLength(4);
    });

    it('reads the customer’s wait from the oldest unanswered message, and clears it on a reply', async () => {
      const first = new Date(Date.now() - 10 * 60_000);
      const conversationId = await customerWrites('7000201', first);
      await record(message('7000201', { sentAt: new Date(Date.now() - 5 * 60_000) }));
      let [item] = await list({ limit: 50 });
      expect(item?.firstUnansweredAt?.toISOString()).toBe(first.toISOString());

      // The owner answers from the phone: nobody owes the customer anything.
      await record(
        message('7000201', { fromUserId: OWNER, text: 'بررسی می‌کنم', sentAt: new Date() }),
      );
      [item] = await list({ limit: 50 });
      expect(item?.conversation.id).toBe(conversationId);
      expect(item?.firstUnansweredAt).toBeNull();
    });

    /*
     * PR #205 review, S1 — one clock. A reply NEXA delivered was stamped with the server's
     * `now`; the customer's messages carry Telegram's whole-second date. These run the REAL
     * lane, with a server clock of their own and a transport answering as Telegram would.
     */
    describe('on one clock (PR #205 review, S1)', () => {
      const second = (at: number) => new Date(Math.floor(at / 1000) * 1000);
      /** A reply sent by an operator, delivered by the lane at `serverNow`, dated `telegramAt`. */
      async function replyDelivered(
        conversationId: string,
        serverNow: Date,
        telegramAt: Date | null,
      ) {
        const c = ctx.container;
        await c.businessConversations.send(scopeA, support, {
          conversationId,
          idempotencyKey: key('send'),
          text: 'بررسی می‌کنم',
        });
        const lane = new BusinessOutboundService({
          outbound: new DrizzleBusinessOutboundRepository(c.database.db),
          conversations: new DrizzleBusinessConversationRepository(c.database.db),
          messages: new DrizzleBusinessMessageRepository(c.database.db),
          control: c.businessConversations,
          transport: {
            sendText: async () => ({ outcome: 'DELIVERED', messageId: 9001, sentAt: telegramAt }),
          },
          autoMode: { autoReplyEnabled: async () => true },
          templates: c.templateResolver,
          escalations: new DrizzleBusinessEscalationRepository(c.database.db),
          uow: c.uow,
          scopeActivity: c.tenants,
          clock: { now: () => serverNow },
          ids: c.ids,
          logger: c.logger,
        });
        expect((await lane.deliverDue(scopeA)).delivered).toBe(1);
      }
      /** The inbox's answer, through the SQL and the contract rule together, as the controller reads it. */
      async function waitOf(conversationId: string) {
        const [item] = await list({ limit: 50 });
        expect(item?.conversation.id).toBe(conversationId);
        return {
          first: item!.firstUnansweredAt,
          since: businessUnansweredSince({
            lastInboundAt: item!.conversation.lastInboundAt,
            lastHumanAt: item!.conversation.lastHumanAt,
            lastAiAt: item!.conversation.lastAiAt,
            firstUnansweredAt: item!.firstUnansweredAt,
          }),
        };
      }

      it('a customer message in the same Telegram second as a reply confirmed at a sub-second now is still unanswered', async () => {
        // In the future, so the lane's clock finds the send due.
        const t1 = second(Date.now() + 60_000);
        const conversationId = await customerWrites('7000211', new Date(t1.getTime() - 30_000));
        // Telegram's answer carried no date: the server's sub-second `now` is the stamp.
        await replyDelivered(conversationId, new Date(t1.getTime() + 400), null);
        expect((await waitOf(conversationId)).since).toBeNull();
        // The customer writes in the reply's own second, and again five seconds later.
        await record(message('7000211', { sentAt: t1 }));
        await record(message('7000211', { sentAt: new Date(t1.getTime() + 5_000) }));
        const wait = await waitOf(conversationId);
        // The SQL and the contract agree: the wait starts at the message in the reply's second.
        expect(wait.first?.toISOString()).toBe(t1.toISOString());
        expect(wait.since?.toISOString()).toBe(t1.toISOString());
      });

      it('a server clock running ahead of Telegram does not mark a later customer message as answered', async () => {
        const t1 = second(Date.now() + 60_000);
        const conversationId = await customerWrites('7000212', new Date(t1.getTime() - 30_000));
        // Telegram dated the reply t1; this host's clock reads five seconds ahead of it.
        await replyDelivered(conversationId, new Date(t1.getTime() + 5_000), t1);
        const [replied] = await list({ limit: 50 });
        expect(replied?.conversation.lastHumanAt?.toISOString()).toBe(t1.toISOString());
        // The customer writes two seconds after the reply, by Telegram's clock.
        const later = new Date(t1.getTime() + 2_000);
        await record(message('7000212', { sentAt: later }));
        const wait = await waitOf(conversationId);
        expect(wait.first?.toISOString()).toBe(later.toISOString());
        expect(wait.since?.toISOString()).toBe(later.toISOString());
      });
    });
  });

  // -------------------------------------------------------------------------------------
  // Provider health
  // -------------------------------------------------------------------------------------

  describe('the provider health panel', () => {
    it('reports each breaker as of the read, the failures, a rejected key and the chain', async () => {
      const service = ctx.container.supportAiConfig;
      for (const provider of ['OPENAI', 'ANTHROPIC', 'ZAI'] as const) {
        await service.setCredential(tenantA, owner, provider, {
          idempotencyKey: key(provider),
          apiKey: `sk-test-${provider}-0123456789`,
          ...(provider === 'ZAI' ? { region: 'INTERNATIONAL' } : {}),
        });
      }
      await ctx.container.database.db.execute(sql`
        UPDATE support_ai_provider_credentials
           SET consecutive_failures = 3, tripped_until = now() + interval '5 minutes'
         WHERE tenant_id = ${SEED_IDS.tenantA} AND provider = 'ANTHROPIC'`);
      await ctx.container.database.db.execute(sql`
        UPDATE support_ai_provider_credentials
           SET consecutive_failures = 3, tripped_until = now() - interval '1 second',
               rejected_at = now()
         WHERE tenant_id = ${SEED_IDS.tenantA} AND provider = 'ZAI'`);

      let view = await service.view(tenantA, owner);
      const by = (provider: string) => view.credentials.find((one) => one.provider === provider)!;
      expect(by('OPENAI')).toMatchObject({
        breaker: 'CLOSED',
        consecutiveFailures: 0,
        rejectedAt: null,
      });
      expect(by('ANTHROPIC')).toMatchObject({ breaker: 'OPEN', consecutiveFailures: 3 });
      expect(by('ZAI').breaker).toBe('HALF_OPEN');
      expect(by('ZAI').rejectedAt).not.toBeNull();
      expect(view.chainUnavailable).toBe(false);

      await ctx.container.opsLog.record(tenantA, {
        code: 'support.ai_provider.unavailable',
        severity: 'WARN',
        message: 'No configured AI provider could answer.',
        dedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
      });
      view = await service.view(tenantA, owner);
      expect(view.chainUnavailable).toBe(true);
      // Another tenant's outage is not this tenant's.
      await ctx.container.opsLog.record(tenantB, {
        code: 'support.ai_provider.available',
        severity: 'INFO',
        message: 'x',
        recoversCode: 'support.ai_provider.unavailable',
        recoversDedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
      });
      expect((await service.view(tenantA, owner)).chainUnavailable).toBe(true);
      await ctx.container.opsLog.record(tenantA, {
        code: 'support.ai_provider.available',
        severity: 'INFO',
        message: 'A provider answered again.',
        recoversCode: 'support.ai_provider.unavailable',
        recoversDedupeKey: SUPPORT_AI_UNAVAILABLE_DEDUPE_KEY,
      });
      expect((await service.view(tenantA, owner)).chainUnavailable).toBe(false);
    });
  });

  // -------------------------------------------------------------------------------------
  // Analytics
  // -------------------------------------------------------------------------------------

  describe('the analytics', () => {
    const start = new Date('2026-09-01T00:00:00.000Z');
    const end = new Date('2026-09-08T00:00:00.000Z');
    const inside = new Date('2026-09-03T12:00:00.000Z');
    const atStart = start;
    const atEnd = end;
    const before = new Date('2026-08-31T23:59:59.999Z');

    /** A conversation of `tenantId` written straight in, with its own connection. */
    async function conversationIn(tenantId: string, bot: string, state = 'AI_ACTIVE') {
      const db = ctx.container.database.db;
      const connectionRowId = randomUUID();
      await db.execute(sql`
        INSERT INTO telegram_business_connections
          (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id,
           owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
        VALUES (${connectionRowId}, ${tenantId}, ${bot}, ${`plan-${connectionRowId}`}, '5000009',
                '5000009', true, ARRAY['can_reply'], now(), now())`);
      const id = randomUUID();
      const chat = String(7_100_000 + Math.floor(Math.random() * 800_000));
      await db.execute(sql`
        INSERT INTO business_conversations
          (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
           peer_telegram_user_id, state, control_epoch, handoff_reason)
        VALUES (${id}, ${tenantId}, ${bot}, '5000009', ${chat}, ${connectionRowId}, ${chat},
                ${state}, 1, ${state === 'HANDOFF_REQUIRED' ? 'HANDOFF_TOPIC' : null})`);
      return id;
    }

    async function escalation(tenantId: string, conversationId: string, epoch: number, at: Date) {
      await ctx.container.database.db.execute(sql`
        INSERT INTO business_conversation_escalations
          (id, tenant_id, conversation_id, control_epoch, reason, ticket_outcome, created_at)
        VALUES (${randomUUID()}, ${tenantId}, ${conversationId}, ${epoch}, 'LOW_CONFIDENCE',
                'NO_CUSTOMER', ${at.toISOString()}::timestamptz)`);
    }

    async function job(
      tenantId: string,
      conversationId: string,
      kind: 'ASSIST_DRAFT' | 'AUTO_DECISION',
      state: string,
      outcome: string | null,
      at: Date,
    ) {
      const auto = kind === 'AUTO_DECISION';
      const sent = state === 'SENT';
      await ctx.container.database.db.execute(sql`
        INSERT INTO support_ai_jobs
          (id, tenant_id, kind, conversation_id, idempotency_key, state, decision,
           sent_outbound_id, trigger_telegram_message_id, trigger_content_version,
           control_epoch, due_at, outcome, created_at)
        VALUES (${randomUUID()}, ${tenantId}, ${kind}, ${conversationId}, ${key('job')},
                ${state}, ${sent ? 'REPLY' : null}, ${sent ? randomUUID() : null},
                ${auto ? 1 : null}, ${auto ? 1 : null}, ${auto ? 1 : null},
                ${auto ? at.toISOString() : null}::timestamptz, ${outcome},
                ${at.toISOString()}::timestamptz)`);
    }

    async function run(
      tenantId: string,
      provider: string,
      outcome: string,
      latencyMs: number,
      tokens: [number | null, number | null],
      at: Date,
    ) {
      await ctx.container.database.db.execute(sql`
        INSERT INTO support_ai_runs
          (id, tenant_id, operation, provider, model, attempt_index, latency_ms,
           input_tokens, output_tokens, outcome, created_at)
        VALUES (${randomUUID()}, ${tenantId}, 'ASSIST_DRAFT', ${provider}, 'model-x', 0,
                ${latencyMs}, ${tokens[0]}, ${tokens[1]}, ${outcome},
                ${at.toISOString()}::timestamptz)`);
    }

    it('labels actual Business and Ticket handoffs under RLS, audit and idempotency', async () => {
      const service = ctx.container.supportHandoffQuality;
      const db = ctx.container.database.db;
      const tenantId = tenantA.tenantId;
      const conversationId = await conversationIn(tenantId, BOT);
      const businessId = ctx.container.ids.uuid();
      const policyId = ctx.container.ids.uuid();
      const providerId = ctx.container.ids.uuid();
      const hardBusinessId = ctx.container.ids.uuid();
      const businessBudgetId = ctx.container.ids.uuid();
      const businessBudgetJobId = ctx.container.ids.uuid();
      const at = inside.toISOString();
      await db.execute(sql`
        INSERT INTO business_conversation_escalations
          (id, tenant_id, conversation_id, control_epoch, reason, handoff_kind, ticket_outcome, created_at, job_id)
        VALUES (${businessId}, ${tenantId}, ${conversationId}, 1, 'LOW_CONFIDENCE', 'SOFT', 'NO_CUSTOMER', ${at}, NULL),
               (${policyId}, ${tenantId}, ${conversationId}, 2, 'HUMAN_REQUESTED', 'HARD', 'NO_CUSTOMER', ${at}, NULL),
               (${providerId}, ${tenantId}, ${conversationId}, 3, 'AI_UNAVAILABLE', 'SOFT', 'NO_CUSTOMER', ${at}, NULL),
               (${hardBusinessId}, ${tenantId}, ${conversationId}, 4, 'AI_REQUESTED', 'HARD', 'NO_CUSTOMER', ${at}, NULL),
               (${businessBudgetId}, ${tenantId}, ${conversationId}, 5, 'AI_UNAVAILABLE', 'SOFT', 'NO_CUSTOMER', ${at}, ${businessBudgetJobId})`);
      await db.execute(sql`INSERT INTO support_ai_jobs (id, tenant_id, kind, conversation_id,
        idempotency_key, due_at, state, trigger_telegram_message_id, trigger_content_version, control_epoch,
        outcome, handoff_reason, budget_handoff_reason)
        VALUES (${businessBudgetJobId}, ${tenantId}, 'AUTO_DECISION', ${conversationId}, ${key('business-job')},
                ${at}, 'FAILED', 1, 1, 4, 'handoff_ai_unavailable', 'AI_UNAVAILABLE', 'LIMIT_REACHED')`);
      const customerId = await new AudienceFixtures(ctx, tenantId).customer({
        telegramUserId: '7993033',
      });
      const categoryId = ctx.container.ids.uuid();
      const ticketId = ctx.container.ids.uuid();
      const messageId = ctx.container.ids.uuid();
      const ticketJobId = ctx.container.ids.uuid();
      const budgetJobId = ctx.container.ids.uuid();
      const hardTicketJobId = ctx.container.ids.uuid();
      const endTicketJobId = ctx.container.ids.uuid();
      await db.execute(sql`INSERT INTO ticket_categories (id, tenant_id, title)
        VALUES (${categoryId}, ${tenantId}, 'آزمایشی')`);
      await db.execute(sql`INSERT INTO tickets (id, tenant_id, customer_id, bot_instance_id,
        category_id, category_title, status, opening_key)
        VALUES (${ticketId}, ${tenantId}, ${customerId}, ${BOT}, ${categoryId}, 'آزمایشی',
                'OPEN', ${key('ticket')})`);
      await db.execute(sql`INSERT INTO ticket_messages (id, tenant_id, ticket_id,
        sender_type, body, idempotency_key, request_hash)
        VALUES (${messageId}, ${tenantId}, ${ticketId}, 'CUSTOMER', 'آزمایشی', ${key('message')}, 'hash')`);
      await db.execute(sql`INSERT INTO support_ai_ticket_jobs (id, tenant_id, ticket_id,
        trigger_message_id, idempotency_key, state, outcome, handoff_reason, topic, budget_handoff_reason,
        due_at, decided_at, created_at, updated_at)
        VALUES (${ticketJobId}, ${tenantId}, ${ticketId}, ${messageId}, ${key('job')},
                'DONE', 'guard_confidence', 'LOW_CONFIDENCE', NULL, NULL, ${at}, ${at}, ${at}, ${at}),
               (${budgetJobId}, ${tenantId}, ${ticketId}, ${messageId}, ${key('job')},
                'DONE', 'handoff_ai_unavailable', 'AI_UNAVAILABLE', NULL, 'LIMIT_REACHED', ${at}, NULL, ${before.toISOString()}, ${at}),
               (${hardTicketJobId}, ${tenantId}, ${ticketId}, ${messageId}, ${key('job')},
                'DONE', 'handoff_ai_requested', 'AI_REQUESTED', 'ACCOUNT_SECURITY', NULL, ${at}, ${at}, ${at}, ${at}),
               (${endTicketJobId}, ${tenantId}, ${ticketId}, ${messageId}, ${key('job')},
                'DONE', 'handoff_ai_unavailable', 'AI_UNAVAILABLE', NULL, 'LIMIT_REACHED', ${at}, NULL, ${at}, ${end.toISOString()})`);
      await db.execute(sql`INSERT INTO support_ai_ticket_holds
        (tenant_id, ticket_id, state, epoch, held_at) VALUES (${tenantId}, ${ticketId}, 'AI_ACTIVE', 2, now())`);
      const input = {
        channel: 'BUSINESS',
        label: 'UNNECESSARY_HANDOFF',
        idempotencyKey: key('label'),
      } as const;
      expect(await refusal(service.label(tenantA, support, businessId, input))).toMatchObject({
        kind: 'CONFLICT',
      });
      const current = await ctx.container.settingsService.get(
        tenantA,
        owner,
        SUPPORT_AI_HANDOFF_QUALITY_KEY,
      );
      await ctx.container.settingsService.set(tenantA, owner, {
        key: SUPPORT_AI_HANDOFF_QUALITY_KEY,
        value: true,
        expectedVersion: current.version,
        idempotencyKey: key('enable'),
      });
      expect(await refusal(service.label(tenantA, finance, businessId, input))).toMatchObject({
        kind: 'PERMISSION_DENIED',
      });
      expect(
        await refusal(
          service.label(
            { ...tenantA, botInstanceId: SEED_IDS.botA2 } as never,
            support,
            businessId,
            input,
          ),
        ),
      ).toMatchObject({ kind: 'NOT_FOUND' });
      expect(await refusal(service.label(tenantA, support, policyId, input))).toMatchObject({
        kind: 'CONFLICT',
      });
      expect(await refusal(service.label(tenantA, support, providerId, input))).toMatchObject({
        kind: 'CONFLICT',
      });
      expect(await refusal(service.label(tenantA, support, hardBusinessId, input))).toMatchObject({
        kind: 'CONFLICT',
      });
      expect(
        (await service.forBusiness(tenantA, [hardBusinessId])).handoffs.get(hardBusinessId),
      ).toEqual({
        source: 'MANDATORY',
        label: 'CORRECT_HANDOFF',
      });
      const wanted = { source: 'OPERATOR', label: 'UNNECESSARY_HANDOFF' };
      expect(await service.label(tenantA, support, businessId, input)).toEqual({
        quality: wanted,
        changed: true,
      });
      expect(await service.label(tenantA, support, businessId, input)).toEqual({
        quality: wanted,
        changed: true,
      });
      expect(
        await service.label(tenantA, support, businessId, {
          ...input,
          idempotencyKey: key('unchanged'),
        }),
      ).toEqual({ quality: wanted, changed: false });
      expect(
        await refusal(
          service.label(tenantA, support, businessId, { ...input, label: 'CORRECT_HANDOFF' }),
        ),
      ).toMatchObject({ kind: 'CONFLICT' });
      const ticketInput = {
        channel: 'TICKET',
        label: 'CORRECT_HANDOFF',
        idempotencyKey: key('ticket-label'),
      } as const;
      expect(
        await refusal(service.label(tenantA, support, budgetJobId, ticketInput)),
      ).toMatchObject({ kind: 'CONFLICT' });
      expect(
        await refusal(service.label(tenantA, support, hardTicketJobId, ticketInput)),
      ).toMatchObject({ kind: 'CONFLICT' });
      expect(
        (await service.forTicket(tenantA, ticketId)).nativeHandoffs.find(
          (row) => row.id === hardTicketJobId,
        )?.quality,
      ).toEqual({
        source: 'MANDATORY',
        label: 'CORRECT_HANDOFF',
      });
      expect(await service.label(tenantA, support, ticketJobId, ticketInput)).toEqual({
        quality: { source: 'OPERATOR', label: 'CORRECT_HANDOFF' },
        changed: true,
      });
      expect(
        (await service.forTicket(tenantA, ticketId)).nativeHandoffs.find(
          (row) => row.id === ticketJobId,
        )?.quality,
      ).toEqual({
        source: 'OPERATOR',
        label: 'CORRECT_HANDOFF',
      });
      const foreign = adminActorFor(
        await createAdmin(ctx.container, tenantB, { username: 'other-sup', roleKeys: ['support'] }),
      );
      expect(
        await refusal(service.label(tenantB, foreign, ticketJobId, ticketInput)),
      ).toMatchObject({ kind: 'NOT_FOUND' });
      expect((await service.forTicket(tenantB, ticketId)).nativeHandoffs).toEqual([]);
      const audit = await db.execute(sql`SELECT entity_id, before, after FROM audit_logs
        WHERE tenant_id = ${tenantId} AND action = 'support_ai.handoff.label' AND result = 'SUCCESS'`);
      expect(audit.rows).toHaveLength(2);
      expect(audit.rows).toContainEqual({
        entity_id: businessId,
        before: { source: 'OPERATOR', label: null },
        after: wanted,
      });
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const facts = await reader.read(tenantA, { start, end });
      expect(facts.handoffQuality).toMatchObject({
        business: {
          total: 5,
          mandatoryCorrect: 2,
          budgetFallback: 1,
          providerFallback: 1,
          operatorEligible: 1,
          operatorUnnecessary: 1,
          operatorUnlabelled: 0,
        },
        ticket: {
          total: 3,
          mandatoryCorrect: 1,
          budgetFallback: 1,
          providerFallback: 0,
          operatorEligible: 1,
          operatorCorrect: 1,
          operatorUnlabelled: 0,
        },
      });
      expect((await reader.read(tenantB, { start, end })).handoffQuality).toMatchObject({
        business: { total: 0 },
        ticket: { total: 0 },
      });
    });

    it('keeps ticket outcomes partitioned using accepted delivery, confirmation and the reopen window', async () => {
      const db = ctx.container.database.db;
      const hour = 3_600_000;
      const now = Date.now();
      const date = (hoursAgo: number) => new Date(now - hoursAgo * hour).toISOString();
      let customerNumber = 7_900_000;
      const makeTicket = async (
        input: {
          tenant?: typeof tenantA | typeof tenantB;
          closed?: number;
          openStatus?: 'OPEN' | 'WAITING_FOR_CUSTOMER';
          signal?: 'CUSTOMER_CONFIRMED' | 'POSITIVE_FEEDBACK';
          created?: number;
          last?: number;
          previous?: string;
          customer?: string;
        } = {},
      ) => {
        const tenant = input.tenant ?? tenantA;
        const bot = tenant.tenantId === tenantA.tenantId ? BOT : SEED_IDS.botB1;
        const customer =
          input.customer ??
          (await new AudienceFixtures(ctx, tenant.tenantId).customer({
            telegramUserId: String(++customerNumber),
          }));
        const id = ctx.container.ids.uuid();
        const category = randomUUID();
        await db.execute(sql`
          INSERT INTO ticket_categories (id, tenant_id, title)
          VALUES (${category}, ${tenant.tenantId}, ${key('category')})`);
        const closed = input.closed === undefined ? null : date(input.closed);
        const last = date(input.last ?? 132);
        await db.execute(sql`
          INSERT INTO tickets (id, tenant_id, customer_id, bot_instance_id, category_id, category_title,
            opening_key, status, closed_at, resolution_signal, resolution_signal_at, created_at,
            last_message_at, previous_ticket_id)
          VALUES (${id}, ${tenant.tenantId}, ${customer}, ${bot}, ${category}, 'آزمایشی', ${key('ticket')},
            ${closed === null ? (input.openStatus ?? 'OPEN') : 'CLOSED'}, ${closed}::timestamptz, ${input.signal ?? null},
            ${input.signal === undefined ? null : last}::timestamptz, ${date(input.created ?? 144)},
            ${last}, ${input.previous ?? null})`);
        let latestTrigger: string | null = null;
        async function message(
          sender: 'AI' | 'ADMIN' | 'CUSTOMER' | 'SYSTEM',
          hoursAgo: number,
          event?: string,
          knownClear = false,
          intent:
            'CONFIRMED_RESOLUTION' | 'ACKNOWLEDGEMENT' | 'ACTIONABLE' | 'UNCERTAIN' | null = null,
          intentRule = 'fixture',
        ) {
          const mid = randomUUID();
          await db.execute(sql`
            INSERT INTO ticket_messages (id, tenant_id, ticket_id, sender_type, body, system_event,
              author_admin_id, idempotency_key, request_hash, created_at, evidence_open,
              reply_intent, intent_version, intent_rule)
            VALUES (${mid}, ${tenant.tenantId}, ${id}, ${sender},
              ${sender === 'SYSTEM' ? null : 'پیام آزمایشی'}, ${event ?? null},
              ${sender === 'ADMIN' ? owner.id : null},
              ${sender === 'SYSTEM' ? null : sender === 'AI' ? `support-ai:ticket-reply:${randomUUID()}` : key('message')},
              ${sender === 'SYSTEM' ? null : 'test-fixture'}, ${date(hoursAgo)},
              ${knownClear ? sql`ARRAY[]::text[]` : sql`NULL`}, ${intent},
              ${intent === null ? null : 2}, ${intent === null ? null : intentRule})`);
          if (sender === 'CUSTOMER') latestTrigger = mid;
          return mid;
        }
        await message('CUSTOMER', input.created ?? 144);
        async function notification(subject: string, hoursAgo: number, accepted: boolean) {
          await db.execute(sql`
            INSERT INTO customer_notifications (id, tenant_id, customer_id, bot_instance_id, kind,
              subject_id, state, resolved_at, created_at)
            VALUES (${randomUUID()}, ${tenant.tenantId}, ${customer}, ${bot}, 'TICKET_REPLY', ${subject},
              ${accepted ? 'DELIVERED' : 'PENDING'}, ${accepted ? date(hoursAgo - 0.1) : null}::timestamptz,
              ${date(hoursAgo)}::timestamptz)`);
        }
        async function aiReply(
          hoursAgo: number,
          accepted: boolean,
          clarifying = false,
          observedClear = false,
          trigger = latestTrigger,
        ) {
          const subject = await message('AI', hoursAgo, undefined, observedClear);
          await db.execute(sql`
            INSERT INTO support_ai_ticket_jobs (id, tenant_id, ticket_id, trigger_message_id,
              reply_message_id, idempotency_key, state, outcome, decision, due_at, created_at)
            VALUES (${randomUUID()}, ${tenant.tenantId}, ${id}, ${trigger}, ${subject}, ${key('job')},
              'DONE', ${clarifying ? 'sent_clarifying' : 'sent'},
              ${clarifying ? 'ASK_CLARIFYING_QUESTION' : 'REPLY'}, ${date(hoursAgo)}, ${date(hoursAgo)})
          `);
          await notification(subject, hoursAgo, accepted);
        }
        return { id, customer, message, aiReply, notification };
      };
      const confirmed = await makeTicket({ closed: 130, signal: 'CUSTOMER_CONFIRMED' });
      await confirmed.aiReply(140, true);
      await confirmed.message('CUSTOMER', 132);
      const confirmedThenThanked = await makeTicket({ last: 131 });
      await confirmedThenThanked.aiReply(140, true);
      await confirmedThenThanked.message('CUSTOMER', 132, undefined, true, 'CONFIRMED_RESOLUTION');
      await confirmedThenThanked.message('CUSTOMER', 131, undefined, true, 'ACKNOWLEDGEMENT');
      const human = await makeTicket({ closed: 130, signal: 'CUSTOMER_CONFIRMED' });
      await human.message('ADMIN', 140);
      await human.message('CUSTOMER', 132);
      const thanked = await makeTicket({ closed: 130, signal: 'POSITIVE_FEEDBACK' });
      await thanked.aiReply(140, true);
      await thanked.message('CUSTOMER', 132);
      const silent = await makeTicket({ closed: 130 });
      await silent.message('CUSTOMER', 143);
      await silent.aiReply(133, true, false, true);
      const lateAcceptance = await makeTicket({ last: 132.95 });
      await lateAcceptance.aiReply(133, true, false, true);
      await lateAcceptance.message('CUSTOMER', 132.95, undefined, false, 'ACTIONABLE');
      const conflictingStaffReply = await makeTicket({ last: 130 });
      const conflictReply = await conflictingStaffReply.message('ADMIN', 140);
      await conflictingStaffReply.notification(conflictReply, 140, true);
      await conflictingStaffReply.message('CUSTOMER', 136, undefined, false, 'ACTIONABLE');
      await conflictingStaffReply.message('CUSTOMER', 135, undefined, true, 'CONFIRMED_RESOLUTION');
      await conflictingStaffReply.message('SYSTEM', 134, 'CLOSED_BY_CUSTOMER');
      await conflictingStaffReply.message('SYSTEM', 130, 'REOPENED_BY_CUSTOMER');
      await conflictingStaffReply.message('CUSTOMER', 130);
      const manual = await makeTicket({ closed: 130 });
      await manual.message('CUSTOMER', 143);
      await manual.message('SYSTEM', 130, 'CLOSED_BY_SUPPORT');
      const unanswered = await makeTicket();
      await unanswered.message('CUSTOMER', 132);
      await unanswered.aiReply(131, false);
      const reopened = await makeTicket({ closed: 130, signal: 'CUSTOMER_CONFIRMED' });
      await reopened.aiReply(133, true);
      // Outside the report's cohort, inside the original ticket's observation window.
      await makeTicket({
        created: 100,
        last: 100,
        customer: reopened.customer,
        previous: reopened.id,
      });
      const recent = await makeTicket({ last: 12 });
      await recent.message('CUSTOMER', 12);
      const unverified = await makeTicket({ closed: 130, signal: 'CUSTOMER_CONFIRMED' });
      await unverified.message('CUSTOMER', 132);
      await unverified.aiReply(140, false);
      const reopenedByStaff = await makeTicket({ closed: 98, last: 98 });
      await reopenedByStaff.message('CUSTOMER', 143);
      await reopenedByStaff.message('SYSTEM', 137, 'CLOSED_BY_SUPPORT');
      await reopenedByStaff.message('SYSTEM', 120, 'REOPENED_BY_SUPPORT');
      await reopenedByStaff.message('CUSTOMER', 110);
      await reopenedByStaff.message('ADMIN', 104);
      await reopenedByStaff.message('SYSTEM', 98, 'CLOSED_BY_SUPPORT');
      const reopenedByCustomer = await makeTicket({ closed: 98, last: 98 });
      await reopenedByCustomer.aiReply(140, true);
      await reopenedByCustomer.message('CUSTOMER', 136, undefined, true, 'CONFIRMED_RESOLUTION');
      await reopenedByCustomer.message('SYSTEM', 134, 'CLOSED_BY_CUSTOMER');
      await reopenedByCustomer.message('SYSTEM', 120, 'REOPENED_BY_CUSTOMER');
      await reopenedByCustomer.message('CUSTOMER', 110);
      await reopenedByCustomer.message('ADMIN', 104);
      await reopenedByCustomer.message('SYSTEM', 98, 'CLOSED_BY_SUPPORT');
      const staffConfirmation = await makeTicket({ closed: 98, last: 98 });
      const staffReply = await staffConfirmation.message('ADMIN', 140);
      await staffConfirmation.notification(staffReply, 140, true);
      await staffConfirmation.message('CUSTOMER', 136, undefined, true, 'CONFIRMED_RESOLUTION');
      await staffConfirmation.message('CUSTOMER', 135, undefined, true, 'ACKNOWLEDGEMENT');
      await staffConfirmation.message('SYSTEM', 134, 'CLOSED_BY_CUSTOMER');
      await staffConfirmation.message('SYSTEM', 120, 'REOPENED_BY_CUSTOMER');
      await staffConfirmation.message('CUSTOMER', 110);
      await staffConfirmation.message('ADMIN', 104);
      await staffConfirmation.message('SYSTEM', 98, 'CLOSED_BY_SUPPORT');
      const withdrawn = await makeTicket({ last: 120 });
      await withdrawn.aiReply(140, true);
      await withdrawn.message('CUSTOMER', 136, undefined, true, 'CONFIRMED_RESOLUTION');
      await withdrawn.message('CUSTOMER', 135, undefined, false, 'ACTIONABLE');
      await withdrawn.message('SYSTEM', 134, 'CLOSED_BY_CUSTOMER');
      await withdrawn.message('SYSTEM', 120, 'REOPENED_BY_CUSTOMER');
      await withdrawn.message('CUSTOMER', 120);
      const clarifying = await makeTicket({ closed: 130, signal: 'CUSTOMER_CONFIRMED' });
      await clarifying.aiReply(140, true, true);
      await clarifying.message('CUSTOMER', 132);
      await makeTicket({ tenant: tenantB, closed: 130, signal: 'POSITIVE_FEEDBACK' });

      const reportReader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const window = { start: new Date(date(146)), end: new Date(date(130)) };
      const returnText = 'همون مشکل دوباره برگشت';
      const nativeReturn = await makeTicket({ last: 36, openStatus: 'WAITING_FOR_CUSTOMER' });
      const staleTrigger = await nativeReturn.message('CUSTOMER', 69);
      await nativeReturn.message('CUSTOMER', 68);
      await nativeReturn.aiReply(67, true, false, false, staleTrigger);
      await nativeReturn.message('CUSTOMER', 66, undefined, true, 'CONFIRMED_RESOLUTION');
      await nativeReturn.message(
        'CUSTOMER',
        65,
        undefined,
        false,
        'UNCERTAIN',
        SAME_ISSUE_RETURN_RULE,
      );
      await nativeReturn.aiReply(64.5, true);
      await nativeReturn.message('CUSTOMER', 64, undefined, true, 'CONFIRMED_RESOLUTION');
      await nativeReturn.message('CUSTOMER', 63, undefined, true, 'ACTIONABLE');
      await nativeReturn.message(
        'CUSTOMER',
        62,
        undefined,
        false,
        'UNCERTAIN',
        SAME_ISSUE_RETURN_RULE,
      );
      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 4,
      });
      // Earlier invalid markers must not hide a later verified return.
      await nativeReturn.aiReply(38, true);
      await nativeReturn.message('CUSTOMER', 36, undefined, true, 'CONFIRMED_RESOLUTION');
      const posted = await ctx.container.tickets.replyByCustomer(tenantA, system(), {
        customerId: nativeReturn.customer as UserId,
        botInstanceId: BOT as BotInstanceId,
        ticketId: nativeReturn.id,
        text: returnText,
        file: null,
        idempotencyKey: key('explicit-return'),
      });
      expect(posted.ticket.status).toBe('WAITING_FOR_SUPPORT');
      expect(
        (
          await db.execute(
            sql`SELECT intent_rule FROM ticket_messages WHERE id = ${posted.message.id}`,
          )
        ).rows,
      ).toEqual([{ intent_rule: SAME_ISSUE_RETURN_RULE }]);

      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 5,
      });
      const crossChannel = await makeTicket({ closed: 36, last: 36 });
      await crossChannel.message('CUSTOMER', 42);
      await crossChannel.message('SYSTEM', 36, 'CLOSED_BY_SUPPORT');
      const chatId = String(customerNumber);
      const conversationId = await customerWrites(chatId, new Date(date(145)));
      await db.execute(
        sql`UPDATE business_conversations SET control_epoch = 1 WHERE id = ${conversationId}`,
      );
      await record(message(chatId, { sentAt: new Date(date(25)), text: returnText }));
      // Account identity alone does not establish that the Ticket and Business conversation
      // handled the same issue. The native escalation relationship is required.
      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 5,
      });
      const escalationId = randomUUID();
      await db.execute(sql`
        INSERT INTO business_conversation_escalations
          (id, tenant_id, conversation_id, control_epoch, reason, ticket_id, ticket_outcome, created_at)
        VALUES (${escalationId}, ${tenantA.tenantId}, ${conversationId}, 1,
                'HANDOFF_TOPIC', ${crossChannel.id}, 'LINKED', ${date(144)}::timestamptz)`);
      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 5,
      });
      // A linked existing ticket may concern any issue. A Business-created ticket supplies
      // the native issue relationship.
      await db.execute(sql`
        UPDATE tickets SET origin = 'BUSINESS_CHAT',
          opening_key = ${`business-conversation:${conversationId}:escalation:1`}
        WHERE id = ${crossChannel.id}`);
      await db.execute(sql`
        UPDATE business_conversation_escalations SET ticket_outcome = 'CREATED' WHERE id = ${escalationId}`);
      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 6,
      });
      // A delivered Business answer between the escalation and the return could refer to a
      // different issue. It makes the older Ticket attribution ambiguous.
      const outboundId = randomUUID();
      await db.execute(sql`
        INSERT INTO business_outbound_messages
          (id, tenant_id, conversation_id, origin, control_epoch, idempotency_key, request_hash,
           state, body, telegram_message_id, resolved_at, created_at, created_by_admin_id)
        VALUES (${outboundId}, ${tenantA.tenantId}, ${conversationId}, 'OPERATOR', 1,
                ${key('intervening-reply')}, 'synthetic-hash', 'DELIVERED', 'موضوع دیگری', 1234,
                ${date(30)}::timestamptz, ${date(31)}::timestamptz, ${owner.id})`);
      expect((await reportReader.read(tenantA, window)).ticketOutcomes?.counts).toContainEqual({
        outcome: 'REOPENED',
        count: 5,
      });
      await db.execute(sql`DELETE FROM business_outbound_messages WHERE id = ${outboundId}`);
      // A newer handoff to a different subject also makes that attribution ambiguous.
      await escalation(tenantA.tenantId, conversationId, 2, new Date(date(27)));
      const report = await new DrizzleSupportAnalyticsReader(db).read(tenantA, {
        start: new Date(date(146)),
        end: new Date(date(130)),
      });
      expect(report.ticketOutcomes?.eligible).toBe(19);
      expect(report.ticketOutcomes?.observationHours).toBe(72);
      expect(
        Object.fromEntries(report.ticketOutcomes!.counts.map((row) => [row.outcome, row.count])),
      ).toEqual({
        CONFIRMED_RESOLVED_AI: 2,
        CONFIRMED_RESOLVED_HUMAN: 1,
        POSITIVE_FEEDBACK_ONLY: 1,
        INFERRED_RESOLVED: 1,
        HUMAN_RESOLVED: 2,
        UNRESOLVED: 4,
        REOPENED: 5,
        NOT_YET_MATURE: 1,
        UNCLASSIFIED: 2,
      });
    });

    it('measures queue and outbound latency only from compatible owned job evidence', async () => {
      const db = ctx.container.database.db;
      const a = await conversationIn(SEED_IDS.tenantA, SEED_IDS.botA1);
      const b = await conversationIn(SEED_IDS.tenantB, SEED_IDS.botB1);
      const stamp = (at: Date, ms: number) => new Date(at.getTime() + ms).toISOString();
      const timedJob = async (
        tenantId: string,
        conversationId: string,
        at: Date,
        claimMs: number,
        outboundState: 'DELIVERED' | 'PENDING',
        acceptMs: number,
      ) => {
        const outboundId = randomUUID();
        await db.execute(sql`
          INSERT INTO business_outbound_messages
            (id, tenant_id, conversation_id, origin, body, control_epoch, idempotency_key,
             request_hash, state, resolved_at, telegram_message_id)
          VALUES (${outboundId}, ${tenantId}, ${conversationId}, 'AUTO', 'Synthetic test reply', 1,
                  ${key('outbound')}, 'test-hash', ${outboundState},
                  ${outboundState === 'DELIVERED' ? stamp(at, 2000 + acceptMs) : null}::timestamptz,
                  ${outboundState === 'DELIVERED' ? 123 : null})`);
        await db.execute(sql`
          INSERT INTO support_ai_jobs
            (id, tenant_id, kind, conversation_id, idempotency_key, state, decision,
             sent_outbound_id, trigger_telegram_message_id, trigger_content_version,
             control_epoch, due_at, first_claimed_at, ready_at, outcome, created_at)
          VALUES (${randomUUID()}, ${tenantId}, 'AUTO_DECISION', ${conversationId}, ${key('job')},
                  'SENT', 'REPLY', ${outboundId}, 1, 1, 1, ${stamp(at, 1000)}::timestamptz,
                  ${stamp(at, 1000 + claimMs)}::timestamptz, ${stamp(at, 2000)}::timestamptz,
                  'sent', ${at.toISOString()}::timestamptz)`);
      };
      await timedJob(SEED_IDS.tenantA, a, start, 100, 'DELIVERED', 50);
      await timedJob(SEED_IDS.tenantA, a, inside, 300, 'DELIVERED', 150);
      await timedJob(SEED_IDS.tenantA, a, inside, -30, 'PENDING', 0);
      // The job entered the cohort before the cutoff. Claim and delivered evidence arrived later.
      await timedJob(SEED_IDS.tenantA, a, new Date(end.getTime() - 1), 200, 'DELIVERED', 100);
      await timedJob(SEED_IDS.tenantA, a, end, 800, 'DELIVERED', 800);
      await timedJob(SEED_IDS.tenantB, b, inside, 900, 'DELIVERED', 900);

      const reader = new DrizzleSupportAnalyticsReader(db);
      expect((await reader.read(tenantA, { start, end })).businessLatency).toEqual({
        queue: { eligible: 4, measured: 3, p50Ms: 200, p95Ms: 290 },
        outbound: { eligible: 4, measured: 3, p50Ms: 100, p95Ms: 145 },
      });
    });

    async function candidate(tenantId: string, conversationId: string, state: string, at: Date) {
      const title = `درس ${randomUUID()}`;
      await ctx.container.database.db.execute(sql`
        INSERT INTO support_learning_candidates
          (id, tenant_id, state, title, normalized_title, body, category, confidence,
           reject_reason, conversation_id, source_outbound_id, job_id, reviewed_at, created_at)
        VALUES (${randomUUID()}, ${tenantId}, ${state}, ${title}, ${title}, 'متن', 'CONNECTION',
                'HIGH', ${state === 'REJECTED' ? 'REVIEWER' : null}, ${conversationId},
                ${randomUUID()}, ${randomUUID()},
                ${state === 'PENDING' ? null : at.toISOString()}::timestamptz,
                ${at.toISOString()}::timestamptz)`);
    }

    async function article(tenantId: string, state: string, enabled: boolean) {
      await ctx.container.database.db.execute(sql`
        INSERT INTO support_knowledge_articles
          (id, tenant_id, source, state, enabled, title, body, category, revision)
        VALUES (${randomUUID()}, ${tenantId}, 'MANUAL', ${state}, ${enabled},
                ${`مقاله ${randomUUID()}`}, 'متن', 'CONNECTION', ${state === 'DRAFT' ? 0 : 1})`);
    }

    async function seedTenant(tenantId: string, bot: string) {
      const one = await conversationIn(tenantId, bot, 'HANDOFF_REQUIRED');
      const two = await conversationIn(tenantId, bot);
      await escalation(tenantId, one, 1, atStart);
      await escalation(tenantId, one, 2, inside);
      await escalation(tenantId, one, 3, atEnd); // excluded: the window is half-open
      await escalation(tenantId, two, 1, before); // excluded: before the window
      await job(tenantId, one, 'AUTO_DECISION', 'SENT', 'sent', inside);
      await job(tenantId, one, 'AUTO_DECISION', 'DISCARDED', 'guard_topic_allowlist', inside);
      await job(tenantId, one, 'AUTO_DECISION', 'DISCARDED', 'dropped_epoch', atStart);
      await job(tenantId, two, 'AUTO_DECISION', 'QUEUED', null, inside);
      await job(tenantId, two, 'AUTO_DECISION', 'SENT', 'sent', atEnd); // excluded
      await job(tenantId, one, 'ASSIST_DRAFT', 'SENT', null, inside);
      await job(tenantId, one, 'ASSIST_DRAFT', 'DISCARDED', null, inside);
      await job(tenantId, two, 'ASSIST_DRAFT', 'FAILED', null, inside);
      await job(tenantId, two, 'ASSIST_DRAFT', 'QUEUED', null, before); // excluded
      for (const latency of [100, 200, 300, 400, 1000]) {
        await run(tenantId, 'OPENAI', 'OK', latency, [1000, 100], inside);
      }
      await run(tenantId, 'OPENAI', 'TIMEOUT', 20000, [null, null], inside);
      await run(tenantId, 'OPENAI', 'OK', 5, [9999, 9999], atEnd); // excluded
      await candidate(tenantId, one, 'PENDING', inside);
      await candidate(tenantId, one, 'REJECTED', inside);
      await candidate(tenantId, two, 'PENDING', before); // excluded
      await article(tenantId, 'APPROVED', true);
      await article(tenantId, 'APPROVED', true);
      await article(tenantId, 'APPROVED', false);
      await article(tenantId, 'DRAFT', true);
    }

    it('AI-13: silence and a delivered clarification without a match count as neither an answer nor a positive rating', async () => {
      const db = ctx.container.database.db;
      const thread = await conversationIn(SEED_IDS.tenantA, SEED_IDS.botA1);
      const outbound = randomUUID();
      const at = inside.toISOString();
      await db.execute(sql`
        INSERT INTO business_outbound_messages
          (id, tenant_id, conversation_id, origin, control_epoch, idempotency_key, request_hash,
           state, body, telegram_message_id, resolved_at, created_at)
        VALUES (${outbound}, ${tenantA.tenantId}, ${thread}, 'AUTO', 1, ${randomUUID()}, 'test',
                'DELIVERED', 'کدام سرویس؟', 171, ${at}::timestamptz, ${at}::timestamptz)`);
      await db.execute(sql`
        INSERT INTO support_ai_jobs
          (id, tenant_id, kind, conversation_id, idempotency_key, state, decision,
           trigger_telegram_message_id, trigger_content_version, control_epoch, due_at, created_at,
           sent_outbound_id, outcome)
        VALUES (${randomUUID()}, ${tenantA.tenantId}, 'AUTO_DECISION', ${thread}, ${randomUUID()},
                'DISCARDED', NULL, 1, 1, 1, ${at}::timestamptz, ${at}::timestamptz, NULL, 'no_action'),
               (${randomUUID()}, ${tenantA.tenantId}, 'AUTO_DECISION', ${thread}, ${randomUUID()},
                'SENT', 'ASK_CLARIFYING_QUESTION', 2, 1, 1, ${at}::timestamptz, ${at}::timestamptz,
                ${outbound}, 'sent_clarifying')`);
      const facts = await new DrizzleSupportAnalyticsReader(db).read(tenantA, { start, end });
      expect(facts.quality).toMatchObject({
        silent: 1,
        clarifications: 1,
        deliveredAnswers: 0,
        feedbackCorrect: 0,
        feedbackRated: 0,
        observed24h: 0,
        observed72h: 0,
      });
      expect(facts.businessFeedback).toEqual({ offered: 0, positive: 0, negative: 0 });
    });

    it('counts only retained satisfaction prompts actually delivered by the exact owned Business job', async () => {
      const owned = await conversationIn(SEED_IDS.tenantA, SEED_IDS.botA1);
      const foreign = await conversationIn(SEED_IDS.tenantB, SEED_IDS.botB1);
      let messageId = 100;
      async function sentPrompt(
        tenantId: string,
        threadId: string,
        {
          feedback,
          delivered = true,
          correctButtons = true,
          epoch = 1,
          date = inside,
          accepted = date,
          outcome = 'sent',
        }: {
          feedback: 'UP' | 'DOWN' | null;
          delivered?: boolean;
          correctButtons?: boolean;
          epoch?: number;
          date?: Date;
          accepted?: Date;
          outcome?: 'sent' | 'sent_payment_delivered';
        },
      ) {
        const outbound = randomUUID();
        const buttonsFor = correctButtons ? outbound : randomUUID();
        const buttons = JSON.stringify([
          [
            { label: 'بله', url: null, callbackData: supportAiCallbackData('yes', buttonsFor) },
            { label: 'خیر', url: null, callbackData: supportAiCallbackData('no', buttonsFor) },
          ],
        ]);
        await ctx.container.database.db.execute(sql`
          INSERT INTO business_outbound_messages
            (id, tenant_id, conversation_id, origin, control_epoch, idempotency_key, request_hash,
             state, body, buttons, feedback, telegram_message_id, resolved_at, created_at)
          VALUES (${outbound}, ${tenantId}, ${threadId}, 'AUTO', ${epoch}, ${randomUUID()}, ${randomUUID()},
                  ${delivered ? 'DELIVERED' : 'PENDING'}, 'fixture answer', ${buttons}::jsonb, ${feedback},
                  ${delivered ? messageId++ : null}, ${delivered ? accepted.toISOString() : null}::timestamptz,
                  ${date.toISOString()}::timestamptz)
        `);
        await ctx.container.database.db.execute(sql`
          INSERT INTO support_ai_jobs
            (id, tenant_id, conversation_id, kind, state, outcome, control_epoch, idempotency_key,
             sent_outbound_id, created_at, ready_at, decision, trigger_telegram_message_id,
             trigger_content_version, due_at)
          VALUES (${randomUUID()}, ${tenantId}, ${threadId}, 'AUTO_DECISION', 'SENT', ${outcome}, 1,
                  ${randomUUID()}, ${outbound}, ${date.toISOString()}::timestamptz, ${date.toISOString()}::timestamptz,
                  'REPLY', 1, 1, ${date.toISOString()}::timestamptz)
        `);
      }
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'UP' });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'DOWN' });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: null });
      await sentPrompt(SEED_IDS.tenantA, owned, {
        feedback: 'UP',
        outcome: 'sent_payment_delivered',
        accepted: atEnd,
      });
      await sentPrompt(SEED_IDS.tenantA, owned, {
        feedback: 'DOWN',
        outcome: 'sent_payment_delivered',
      });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: null, delivered: false });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'UP', correctButtons: false });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'UP', epoch: 2 });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'UP', date: atEnd });
      await sentPrompt(SEED_IDS.tenantA, owned, { feedback: 'UP', date: before, accepted: inside });
      await sentPrompt(SEED_IDS.tenantB, foreign, { feedback: 'DOWN' });
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      expect((await reader.read(tenantA, { start, end })).businessFeedback).toEqual({
        offered: 5,
        positive: 2,
        negative: 2,
      });
      expect((await reader.read(tenantB, { start, end })).businessFeedback).toEqual({
        offered: 1,
        positive: 0,
        negative: 1,
      });
    });

    it('partitions matured Business sessions and reports only the priced subset of recorded calls', async () => {
      const db = ctx.container.database.db;
      const owned = await conversationIn(SEED_IDS.tenantA, SEED_IDS.botA1);
      const foreign = await conversationIn(SEED_IDS.tenantB, SEED_IDS.botB1);
      const price = randomUUID();
      const articleId = randomUUID();
      await db.execute(sql`
        INSERT INTO support_ai_model_prices
          (id, provider, model, effective_from, input_micros_per_million, output_micros_per_million)
        VALUES (${price}, 'OPENAI', ${`synthetic-${price}`}, '2026-01-01', 1000, 1000)
      `);
      for (const [tenantId, conversation, cost] of [
        [SEED_IDS.tenantA, owned, 40],
        [SEED_IDS.tenantB, foreign, 200],
      ] as const) {
        const reply = randomUUID();
        const when = inside.toISOString();
        await db.execute(sql`
          INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id, origin, kind, sent_at)
          VALUES (${randomUUID()}, ${tenantId}, ${conversation}, 1, 'INBOUND', 'TEXT', ${when}::timestamptz),
                 (${randomUUID()}, ${tenantId}, ${conversation}, 3, 'INBOUND', 'TEXT', ${when}::timestamptz + interval '4 days'),
                 (${randomUUID()}, ${tenantId}, ${conversation}, 4, 'INBOUND', 'TEXT', ${when}::timestamptz + interval '30 days'),
                 (${randomUUID()}, ${tenantId}, ${conversation}, 5, 'HUMAN', 'TEXT', ${when}::timestamptz + interval '30 days 1 hour');
        `);
        await db.execute(sql`
          INSERT INTO business_outbound_messages
            (id, tenant_id, conversation_id, origin, control_epoch, idempotency_key, request_hash,
             state, body, telegram_message_id, resolved_at, created_at)
          VALUES (${reply}, ${tenantId}, ${conversation}, 'AUTO', 1, ${randomUUID()}, ${randomUUID()},
                  'DELIVERED', 'Synthetic answer', 2, ${when}::timestamptz + interval '1 minute', ${when}::timestamptz)
        `);
        await db.execute(sql`
          INSERT INTO support_ai_jobs
            (id, tenant_id, conversation_id, kind, state, outcome, control_epoch, idempotency_key,
             sent_outbound_id, created_at, ready_at, decision, trigger_telegram_message_id,
             trigger_content_version, due_at, knowledge_cited)
          VALUES (${randomUUID()}, ${tenantId}, ${conversation}, 'AUTO_DECISION', 'SENT', 'sent', 1,
                  ${randomUUID()}, ${reply}, ${when}::timestamptz, ${when}::timestamptz,
                  'REPLY', 1, 1, ${when}::timestamptz,
                  ${JSON.stringify([{ source: 'KNOWLEDGE', id: articleId, revision: 1 }])}::jsonb)
        `);
        await db.execute(sql`
          INSERT INTO support_ai_runs
            (id, tenant_id, operation, provider, model, attempt_index, latency_ms, outcome,
             channel, technical_route, est_cost_micros, price_id, created_at)
          VALUES (${randomUUID()}, ${tenantId}, 'AUTO_DECISION', 'OPENAI', 'synthetic', 0, 5, 'OK',
                  'CHAT', true, ${cost}, ${price}, ${when}::timestamptz),
                 (${randomUUID()}, ${tenantId}, 'AUTO_DECISION', 'OPENAI', 'synthetic', 0, 5, 'TIMEOUT',
                  'CHAT', true, NULL, NULL, ${when}::timestamptz)
        `);
      }
      const reader = new DrizzleSupportAnalyticsReader(ctx.applicationDatabase.db);
      const measured = await reader.read(tenantA, { start, end });
      expect(measured.businessOutcomes?.eligible).toBe(2);
      expect(measured.businessOutcomes?.counts).toEqual(
        expect.arrayContaining([
          { outcome: 'UNCLASSIFIED', count: 1 },
          { outcome: 'UNRESOLVED', count: 1 },
          { outcome: 'CONFIRMED_RESOLVED_AI', count: 0 },
        ]),
      );
      expect(measured.attemptCosts).toEqual([
        {
          channel: 'BUSINESS',
          route: 'TECHNICAL',
          recordedCalls: 2,
          pricedCalls: 1,
          pricedSubsetUsdMicros: '40',
          totalEstimatedUsdMicros: null,
        },
      ]);
      expect(
        (await reader.read(tenantB, { start, end })).attemptCosts?.[0]?.pricedSubsetUsdMicros,
      ).toBe('200');
      const citedStart = new Date(inside.getTime() + 30_000).toISOString();
      const cited = (revision: number) =>
        withDatabaseScope(tenantA, () =>
          ctx.applicationDatabase.db.transaction((tx) =>
            readBusinessCohort(tx, tenantA.tenantId, citedStart, end.toISOString(), {
              articleId,
              revision,
              before: false,
            }),
          ),
        );
      expect((await cited(1)).eligible).toBe(1);
      expect((await cited(2)).eligible).toBe(0);
      await db.execute(sql`
        UPDATE business_outbound_messages SET feedback = 'UP', buttons = jsonb_build_array(
          jsonb_build_array(jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.yes}:`} || id::text),
                            jsonb_build_object('callbackData', ${`sai:${SUPPORT_AI_CALLBACK_ACTIONS.no}:`} || id::text)))
        WHERE tenant_id = ${SEED_IDS.tenantA} AND conversation_id = ${owned}
      `);
      const count = async (outcome: string) =>
        (await cited(1)).counts.find((row) => row.outcome === outcome)?.count;
      expect(await count('POSITIVE_FEEDBACK_ONLY')).toBe(1);
      await db.execute(sql`
        INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id, origin, kind, sent_at)
        VALUES (${randomUUID()}, ${SEED_IDS.tenantA}, ${owned}, 11, 'INBOUND', 'TEXT', ${inside.toISOString()}::timestamptz - interval '10 hours'),
               (${randomUUID()}, ${SEED_IDS.tenantA}, ${owned}, 12, 'INBOUND', 'TEXT', ${inside.toISOString()}::timestamptz - interval '5 hours');
      `);
      expect(await count('POSITIVE_FEEDBACK_ONLY')).toBe(0);
      expect(await count('UNCLASSIFIED')).toBe(1);
    });

    it('counts each figure in [start, end), tenant by tenant', async () => {
      await seedTenant(SEED_IDS.tenantA, SEED_IDS.botA1);
      await seedTenant(SEED_IDS.tenantB, SEED_IDS.botB1);
      // Tenant B has more of everything; none of it may reach tenant A's figures.
      await seedTenant(SEED_IDS.tenantB, SEED_IDS.botB1);

      const facts = await new DrizzleSupportAnalyticsReader(ctx.container.database.db).read(
        tenantA,
        { start, end },
      );
      const conversations = Object.fromEntries(facts.conversations.map((r) => [r.state, r.count]));
      expect(conversations).toEqual({ HANDOFF_REQUIRED: 1, AI_ACTIVE: 1 });
      expect(facts.handoffs).toEqual([{ reason: 'LOW_CONFIDENCE', count: 2 }]);
      expect(facts.businessLatency).toEqual({
        queue: { eligible: 4, measured: 0, p50Ms: null, p95Ms: null },
        outbound: { eligible: 1, measured: 0, p50Ms: null, p95Ms: null },
      });

      const jobs = (kind: string) =>
        facts.jobs
          .filter((row) => row.kind === kind)
          .map((row) => `${row.state}/${row.outcome ?? '-'}=${row.count}`)
          .sort();
      expect(jobs('AUTO_DECISION')).toEqual([
        'DISCARDED/dropped_epoch=1',
        'DISCARDED/guard_topic_allowlist=1',
        'QUEUED/-=1',
        'SENT/sent=1',
      ]);
      expect(jobs('ASSIST_DRAFT')).toEqual(['DISCARDED/-=1', 'FAILED/-=1', 'SENT/-=1']);

      const ok = facts.runs.find((row) => row.provider === 'OPENAI' && row.outcome === 'OK')!;
      // percentile_cont over 100, 200, 300, 400, 1000: the median and the 95th, continuous.
      expect(ok).toMatchObject({
        runs: 5,
        p50LatencyMs: 300,
        p95LatencyMs: 880,
        inputTokens: 5000,
        outputTokens: 500,
      });
      // A run that reported no tokens counts as zero, not as a missing group.
      expect(
        facts.runs.find((row) => row.provider === 'OPENAI' && row.outcome === 'TIMEOUT'),
      ).toMatchObject({ runs: 1, inputTokens: 0, outputTokens: 0 });

      const candidates = Object.fromEntries(facts.candidates.map((r) => [r.state, r.count]));
      expect(candidates).toEqual({ PENDING: 1, REJECTED: 1 });
      const articles = facts.articles
        .map((row) => `${row.source}/${row.state}/${String(row.enabled)}=${row.count}`)
        .sort();
      expect(articles).toEqual([
        'MANUAL/APPROVED/false=1',
        'MANUAL/APPROVED/true=2',
        'MANUAL/DRAFT/true=1',
      ]);
    });

    /*
     * TB9's review (PR #204) added the RETIRE proposal: a built article whose source left the
     * allowlist is retired by a named apply. Knowledge by source is a snapshot of articles, so a
     * retired built article is counted under NEXA_BUILD / RETIRED, and never as approved.
     */
    /*
     * PR #205 review, N3: the six statements are one observation. A handoff committed from
     * ANOTHER connection after the first statement is invisible to the rest of the read under
     * one repeatable-read snapshot; read statement by statement, it would be counted in the
     * handoffs while the conversations beside it were read a moment earlier.
     */
    it('reads every figure from one snapshot, blind to a commit made mid-read', async () => {
      const db = ctx.container.database.db;
      const conversationId = await conversationIn(SEED_IDS.tenantA, SEED_IDS.botA1);
      await escalation(SEED_IDS.tenantA, conversationId, 1, inside);
      const configs: unknown[] = [];
      const racing = new Proxy(db, {
        get(target, property, receiver) {
          if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown;
          return (fn: (tx: unknown) => Promise<unknown>, config: unknown) => {
            configs.push(config);
            return target.transaction(async (tx) => {
              let first = true;
              return fn(
                new Proxy(tx, {
                  get(inner, name, innerReceiver) {
                    if (name !== 'execute') {
                      return Reflect.get(inner, name, innerReceiver) as unknown;
                    }
                    return async (query: never) => {
                      const result = await inner.execute(query);
                      if (first) {
                        first = false;
                        // Committed on its own connection, after the snapshot was taken.
                        await escalation(SEED_IDS.tenantA, conversationId, 2, inside);
                      }
                      return result;
                    };
                  },
                }),
              );
            }, config as never);
          };
        },
      });
      const during = await new DrizzleSupportAnalyticsReader(racing).read(tenantA, { start, end });
      expect(configs).toEqual([{ isolationLevel: 'repeatable read', accessMode: 'read only' }]);
      expect(during.handoffs).toEqual([{ reason: 'LOW_CONFIDENCE', count: 1 }]);
      // It did commit: a read that starts afterwards counts it.
      const after = await new DrizzleSupportAnalyticsReader(db).read(tenantA, { start, end });
      expect(after.handoffs).toEqual([{ reason: 'LOW_CONFIDENCE', count: 2 }]);
    });

    it('knowledge by source counts a built article retired by a RETIRE proposal', async () => {
      const c = ctx.container;
      const faq = await c.supportFaqs.create(tenantA, owner, {
        idempotencyKey: `faq-${randomUUID()}`,
        question: 'چطور وصل شوم؟',
        answer: 'برنامه را باز کنید و لینک اشتراک را وارد کنید.',
        sortOrder: 0,
      });
      const run = () =>
        c.supportKnowledgeBuild.run(tenantA, owner, { idempotencyKey: `run-${randomUUID()}` });
      const first = await run();
      await c.supportKnowledgeBuild.apply(tenantA, owner, first.build.id, {
        idempotencyKey: `apply-${randomUUID()}`,
        proposalIds: null,
      });
      const built = async () =>
        (await c.supportAnalytics.analytics(tenantA, owner, { range: 'TODAY' })).knowledgeBySource
          .filter((row) => row.source === 'NEXA_BUILD')
          .map(({ state, count }) => ({ state, count }));
      // Every allowlisted source built an article (the seed has more than this FAQ).
      const [approved] = await built();
      expect(approved).toMatchObject({ state: 'APPROVED' });
      const n = approved!.count;
      await c.database.db.execute(
        sql`UPDATE support_faqs SET status = 'INACTIVE' WHERE id = ${faq.id}`,
      );
      const next = await run();
      const retire = next.proposals.find((p) => p.kind === 'RETIRE')!;
      expect(next.build.counts.retire).toBe(1);
      await c.supportKnowledgeBuild.apply(tenantA, owner, next.build.id, {
        idempotencyKey: `retire-${randomUUID()}`,
        proposalIds: [retire.id],
      });
      expect(await built()).toEqual(
        expect.arrayContaining([
          { state: 'APPROVED', count: n - 1 },
          { state: 'RETIRED', count: 1 },
        ]),
      );
      expect(await built()).toHaveLength(2);
    });

    it('is charged support_ai.configure before anything is read, and answers in the reports’ range', async () => {
      expect(
        (
          await refusal(
            ctx.container.supportAnalytics.analytics(tenantA, support, { range: 'LAST_7_DAYS' }),
          )
        ).kind,
      ).toBe('PERMISSION_DENIED');
      // The refusal is recorded, naming the key it lacked.
      const denied = await ctx.container.database.db.execute(sql`
        SELECT count(*)::int AS n FROM operational_events
         WHERE tenant_id = ${SEED_IDS.tenantA} AND code = 'access.permission_denied'
           AND context->>'permission' = 'support_ai.configure'`);
      expect((denied.rows[0] as { n: number }).n).toBe(1);

      const conversationId = await customerWrites('7000301');
      await handOff(conversationId);
      const answer = await ctx.container.supportAnalytics.analytics(tenantA, owner, {
        range: 'TODAY',
      });
      expect(supportAnalyticsResponseSchema.safeParse(answer).success).toBe(true);
      expect(answer.period.range).toBe('TODAY');
      expect(Date.parse(answer.period.start)).toBeLessThanOrEqual(Date.now());
      expect(Date.parse(answer.period.end)).toBeGreaterThan(Date.now());
      expect(answer.conversationsNow.find((r) => r.state === 'HANDOFF_REQUIRED')?.count).toBe(1);
      expect(answer.handoffsByReason).toEqual([{ reason: 'HANDOFF_TOPIC', count: 1 }]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Over HTTP
// ---------------------------------------------------------------------------------------

describe('TB10 — over HTTP', () => {
  const ORIGIN = 'https://admin.example.test';
  let api: ApiApp;
  let cookie: string;
  const inject = (options: Record<string, unknown>) =>
    api.app
      .getHttpAdapter()
      .getInstance()
      .inject(options as never);

  beforeAll(async () => {
    const config = testConfig({ WEB_ADMIN_ORIGINS: ORIGIN });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(async () => {
    await resetDatabase(api.container.database.db);
    await seed(api.container.database.db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    await createAdmin(api.container, tenantA, {
      username: 'owner-tb10-http',
      password: 'the-owners-real-password',
      roleKeys: ['owner'],
    });
    const login = await inject({
      method: 'POST',
      url: `${API_PREFIX}${AUTH_ROUTES.login}`,
      headers: { origin: ORIGIN },
      payload: { username: 'owner-tb10-http', password: 'the-owners-real-password' },
    });
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(
      String(login.headers['set-cookie'] ?? ''),
    );
    if (match === null) throw new Error('No session cookie.');
    cookie = `${SESSION_COOKIE_NAME}=${match[1] as string}`;
  });

  it('answers the analytics for a preset, and refuses a malformed range with a 400', async () => {
    const ok = await inject({
      method: 'GET',
      url: `${API_PREFIX}${SUPPORT_ANALYTICS_ROUTES.analytics}?range=LAST_30_DAYS`,
      headers: { cookie },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(supportAnalyticsResponseSchema.safeParse(ok.json()).success).toBe(true);
    for (const query of ['range=CUSTOM', 'range=LAST_7_DAYS&from=1405-07-01', 'range=EVER', '']) {
      const bad = await inject({
        method: 'GET',
        url: `${API_PREFIX}${SUPPORT_ANALYTICS_ROUTES.analytics}?${query}`,
        headers: { cookie },
      });
      expect(bad.statusCode, query).toBe(400);
    }
  });

  it('pages the inbox by the cursor it issued, and refuses one it did not', async () => {
    const first = await inject({
      method: 'GET',
      url: `${API_PREFIX}${BUSINESS_CHAT_ROUTES.list}`,
      headers: { cookie },
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(businessChatListResponseSchema.safeParse(first.json()).success).toBe(true);
    const id = randomUUID();
    const good = await inject({
      method: 'GET',
      url: `${API_PREFIX}${BUSINESS_CHAT_ROUTES.list}?cursor=${encodeURIComponent(`1|2026-10-01T10:00:00.000Z|${id}`)}`,
      headers: { cookie },
    });
    expect(good.statusCode, good.body).toBe(200);
    for (const cursor of [
      `2026-10-01T10:00:00.000Z|${id}`, // TB2's two-key form
      `2|2026-10-01T10:00:00.000Z|${id}`,
      `1|yesterday|${id}`,
      `1|2026-10-01T10:00:00.000Z|not-a-uuid`,
    ]) {
      const bad = await inject({
        method: 'GET',
        url: `${API_PREFIX}${BUSINESS_CHAT_ROUTES.list}?cursor=${encodeURIComponent(cursor)}`,
        headers: { cookie },
      });
      expect(bad.statusCode, cursor).toBe(400);
    }
  });

  it('serves the A3 handoff reasons in every read the pre-A3 bundle still parses (review of PR #248)', async () => {
    const db = api.container.database.db;
    const tenantId = tenantA.tenantId;
    const REASONS = ['NO_PROGRESS', 'REPEATED_ADVICE', 'INBOUND_FLOOD'] as const;
    const customerId = randomUUID();
    await db.execute(sql`INSERT INTO customers (id, tenant_id, telegram_user_id, first_name)
      VALUES (${customerId}, ${tenantId}, '7390001', 'Reasons')`);
    const categoryId = randomUUID();
    await db.execute(sql`INSERT INTO ticket_categories (id, tenant_id, title)
      VALUES (${categoryId}, ${tenantId}, 'General')`);
    // A v7 id: the ticket routes accept nothing else.
    const ticketId = api.container.ids.uuid();
    await db.execute(sql`INSERT INTO tickets (id, tenant_id, customer_id, bot_instance_id,
        category_id, category_title, status, opening_key, origin)
      VALUES (${ticketId}, ${tenantId}, ${customerId}, ${SEED_IDS.botA1}, ${categoryId}, 'General',
              'OPEN', ${`a3-${ticketId}`}, 'BUSINESS_CHAT')`);
    const conversations = new Map<string, (typeof REASONS)[number]>();
    for (const [i, reason] of REASONS.entries()) {
      const connectionRowId = randomUUID();
      await db.execute(sql`
        INSERT INTO telegram_business_connections
          (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id,
           owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
        VALUES (${connectionRowId}, ${tenantId}, ${SEED_IDS.botA1}, ${`a3-${connectionRowId}`},
                '5000009', '5000009', true, ARRAY['can_reply'], now(), now())`);
      const conversationId = randomUUID();
      const chat = String(7_310_001 + i);
      await db.execute(sql`
        INSERT INTO business_conversations
          (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
           peer_telegram_user_id, state, control_epoch, handoff_reason)
        VALUES (${conversationId}, ${tenantId}, ${SEED_IDS.botA1}, '5000009', ${chat},
                ${connectionRowId}, ${chat}, 'HANDOFF_REQUIRED', 1, ${reason})`);
      await db.execute(sql`
        INSERT INTO business_conversation_escalations
          (id, tenant_id, conversation_id, control_epoch, reason, ticket_id, ticket_outcome)
        VALUES (${randomUUID()}, ${tenantId}, ${conversationId}, 1, ${reason}, ${ticketId},
                'LINKED')`);
      const outcome = `guard_${reason.toLowerCase()}`;
      for (const [k, jobOutcome] of [outcome, 'no_action'].entries()) {
        await db.execute(sql`
          INSERT INTO support_ai_jobs
            (id, tenant_id, kind, conversation_id, idempotency_key, state, decision,
             trigger_telegram_message_id, trigger_content_version, control_epoch, due_at, outcome)
          VALUES (${randomUUID()}, ${tenantId}, 'AUTO_DECISION', ${conversationId},
                  ${`a3-${conversationId}-${k}`}, 'DISCARDED', NULL, ${k + 1}, 1, 1, now(),
                  ${jobOutcome})`);
      }
      conversations.set(conversationId, reason);
    }
    const read = async (url: string) => {
      const response = await inject({
        method: 'GET',
        url: `${API_PREFIX}${url}`,
        headers: { cookie },
      });
      expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      return response.json() as unknown;
    };
    const parsesOld = (
      schema: { safeParse: (v: unknown) => { success: boolean; error?: unknown } },
      body: unknown,
      what: string,
    ) => {
      const parsed = schema.safeParse(body);
      expect(parsed.success, `${what}: ${JSON.stringify(parsed.error)}`).toBe(true);
    };

    // The inbox: the pre-A3 bundle parses it; this one reads every real reason.
    const list = await read(BUSINESS_CHAT_ROUTES.list);
    parsesOld(frozenPreA3ChatList, list, 'inbox');
    const rows = businessChatListResponseSchema.parse(list).conversations;
    for (const [id, reason] of conversations) {
      const row = rows.find((one) => one.id === id);
      expect(row?.handoffReason).toBe('LOOP_GUARD');
      expect(businessHandoffReasonOf(row!.handoffReason, row!.handoffReasonDetail)).toBe(reason);
    }
    // Each conversation's detail: the conversation's reason and its escalation's.
    for (const [id, reason] of conversations) {
      const detail = await read(BUSINESS_CHAT_ROUTES.detail(id));
      parsesOld(frozenPreA3ChatDetail, detail, `detail ${reason}`);
      const current = businessChatDetailResponseSchema.parse(detail);
      expect(
        businessHandoffReasonOf(
          current.conversation.handoffReason,
          current.conversation.handoffReasonDetail,
        ),
      ).toBe(reason);
      expect(
        current.escalations.map((one) => businessHandoffReasonOf(one.reason, one.reasonDetail)),
      ).toEqual([reason]);
    }
    // The ticket the three escalated to.
    const ticket = await read(TICKET_ROUTES.detail(ticketId));
    parsesOld(frozenPreA3TicketEscalations, ticket, 'ticket');
    expect(
      ticketDetailResponseSchema
        .parse(ticket)
        .escalations.map((one) => businessHandoffReasonOf(one.reason, one.reasonDetail))
        .sort(),
    ).toEqual([...REASONS].sort());
    // The analytics: folded for the old bundle, true counts for this one.
    const analytics = await read(`${SUPPORT_ANALYTICS_ROUTES.analytics}?range=TODAY`);
    parsesOld(frozenPreA3Analytics, analytics, 'analytics');
    const parsed = supportAnalyticsResponseSchema.parse(analytics);
    expect(parsed.handoffsByReason).toEqual([{ reason: 'LOOP_GUARD', count: 3 }]);
    expect(
      [...supportHandoffCountsOf(parsed)].sort((a, b) => a.reason.localeCompare(b.reason)),
    ).toEqual([...REASONS].sort().map((reason) => ({ reason, count: 1 })));
    expect(parsed.auto.byOutcome).toEqual([{ outcome: 'guard_consecutive', count: 3 }]);
    expect(
      Object.fromEntries(supportAutoOutcomeCountsOf(parsed).map((row) => [row.outcome, row.count])),
    ).toEqual({
      no_action: 3,
      guard_no_progress: 1,
      guard_repeated_advice: 1,
      guard_inbound_flood: 1,
    });
  });

  it('serves a handoff notice in the detail that the pre-A4 bundle still parses (review of PR #248, CX1)', async () => {
    const db = api.container.database.db;
    const tenantId = tenantA.tenantId;
    const connectionRowId = randomUUID();
    await db.execute(sql`
      INSERT INTO telegram_business_connections
        (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id,
         owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
      VALUES (${connectionRowId}, ${tenantId}, ${SEED_IDS.botA1}, ${`cx1-${connectionRowId}`},
              '5000009', '5000009', true, ARRAY['can_reply'], now(), now())`);
    const conversationId = randomUUID();
    await db.execute(sql`
      INSERT INTO business_conversations
        (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
         peer_telegram_user_id, state, control_epoch, handoff_reason)
      VALUES (${conversationId}, ${tenantId}, ${SEED_IDS.botA1}, '5000009', '7300001',
              ${connectionRowId}, '7300001', 'HANDOFF_REQUIRED', 2, 'HANDOFF_TOPIC')`);
    await db.execute(sql`
      INSERT INTO business_outbound_messages
        (id, tenant_id, conversation_id, origin, body, template_key, control_epoch,
         idempotency_key, request_hash, state, resolved_at)
      VALUES (${randomUUID()}, ${tenantId}, ${conversationId}, 'HANDOFF_NOTICE', NULL,
              'bot.support.handoff_notice', 2, ${`cx1-${randomUUID()}`}, 'h', 'DELIVERED', now())`);
    const detail = await inject({
      method: 'GET',
      url: `${API_PREFIX}${BUSINESS_CHAT_ROUTES.detail(conversationId)}`,
      headers: { cookie },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const body = detail.json() as unknown;
    // The bundle a rolling deploy may still be serving: its strict three-value origin.
    const old = frozenPreA4DetailOutbound.safeParse(body);
    expect(old.success, JSON.stringify(old.error?.issues)).toBe(true);
    expect(old.data?.outbound.map((row) => row.origin)).toEqual(['AUTO']);
    // This bundle reads the real origin back.
    const current = businessChatDetailResponseSchema.parse(body);
    expect(current.outbound.map(businessOutboundOriginOf)).toEqual(['HANDOFF_NOTICE']);
  });
});
